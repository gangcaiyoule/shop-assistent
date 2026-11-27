package httpapi

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"shop-assistent/backend/application/conversation"
)

const chatTimeout = 5 * time.Minute

func (h *Handler) createConversation(w http.ResponseWriter, r *http.Request) {
	var input struct {
		ScenarioID string `json:"scenario_id"`
	}
	if err := decode(r, &input); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	created, err := h.conversations.CreateConversation(r.Context(), input.ScenarioID)
	if err != nil {
		failConversation(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, created)
}

func (h *Handler) getConversation(w http.ResponseWriter, r *http.Request) {
	found, err := h.conversations.GetConversation(r.Context(), r.PathValue("id"))
	if err != nil {
		failConversation(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, found)
}

func (h *Handler) sendMessage(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Message string `json:"message"`
	}
	if err := decode(r, &input); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	question, err := validateQuestion(input.Message)
	if err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	h.runChat(w, r, r.PathValue("id"), question)
}

// chat keeps the original single-question entry point available for existing callers.
func (h *Handler) chat(w http.ResponseWriter, r *http.Request) {
	var input struct {
		ScenarioID string `json:"scenario_id"`
		Message    string `json:"message"`
	}
	if err := decode(r, &input); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	question, err := validateQuestion(input.Message)
	if err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	created, err := h.conversations.CreateConversation(r.Context(), input.ScenarioID)
	if err != nil {
		failConversation(w, err)
		return
	}
	w.Header().Set("X-Conversation-ID", created.ID)
	h.runChat(w, r, created.ID, question)
}

func validateQuestion(question string) (string, error) {
	question = strings.TrimSpace(question)
	if question == "" || utf8.RuneCountInString(question) > 1000 || strings.ContainsRune(question, 0) {
		return "", errors.New("问题长度应为 1 至 1000 字，并且不能包含空字符")
	}
	return question, nil
}

func failConversation(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, conversation.ErrScenarioNotFound):
		fail(w, http.StatusBadRequest, err)
	case errors.Is(err, conversation.ErrNotFound):
		fail(w, http.StatusNotFound, err)
	case errors.Is(err, conversation.ErrBusy):
		fail(w, http.StatusConflict, err)
	case errors.Is(err, conversation.ErrRunInactive):
		fail(w, http.StatusForbidden, err)
	default:
		log.Printf("conversation storage: %v", err)
		fail(w, http.StatusInternalServerError, errors.New("对话存储暂时不可用，请重试"))
	}
}

func (h *Handler) runChat(w http.ResponseWriter, r *http.Request, id, question string) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		fail(w, http.StatusInternalServerError, errors.New("服务器不支持流式输出"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), chatTimeout)
	defer cancel()
	run, err := h.conversations.BeginTurn(ctx, id, question, chatTimeout+15*time.Second)
	if err != nil {
		failConversation(w, err)
		return
	}
	var output turnOutput
	settled := false
	finish := func() error {
		// Store the partial turn and release its lease even if the browser disconnected.
		storeCtx, stop := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer stop()
		return h.conversations.FinishTurn(storeCtx, run, output.result())
	}
	defer func() {
		if settled {
			return
		}
		if output.error == "" {
			output.error = "分析连接中断，请重试"
		}
		if err := finish(); err != nil && !errors.Is(err, conversation.ErrRunInactive) {
			log.Printf("finish interrupted conversation: %v", err)
		}
	}()
	var body bytes.Buffer
	if err := json.NewEncoder(&body).Encode(run); err != nil {
		output.error = "无法构建分析请求"
		output.keepProvider = true
		fail(w, http.StatusInternalServerError, errors.New(output.error))
		return
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, h.agentURL+"/run", &body)
	if err != nil {
		output.error = "Agent Runtime 地址无效"
		output.keepProvider = true
		fail(w, http.StatusInternalServerError, errors.New(output.error))
		return
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := h.client.Do(req)
	if err != nil {
		output.error = "Agent Runtime 不可用，请重试"
		output.keepProvider = true
		fail(w, http.StatusServiceUnavailable, errors.New(output.error))
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		output.error = fmt.Sprintf("Agent Runtime 拒绝分析请求 (%d)", resp.StatusCode)
		output.keepProvider = true
		fail(w, http.StatusBadGateway, errors.New(output.error))
		return
	}
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Accel-Buffering", "no")
	flusher.Flush()
	if !forwardAgentStream(w, flusher, resp, &output) {
		return
	}
	if err := finish(); err != nil {
		log.Printf("finish conversation: %v", err)
		output.error = "分析结果未保存，请重试"
		writeChatEvent(w, flusher, chatEvent{Type: "error", Message: output.error})
		return
	}
	settled = true
	writeChatEvent(w, flusher, chatEvent{Type: "done"})
}

type chatEvent struct {
	Type              string `json:"type"`
	Text              string `json:"text,omitempty"`
	Message           string `json:"message,omitempty"`
	ProviderSessionID string `json:"provider_session_id,omitempty"`
	conversation.ToolCall
}

type turnOutput struct {
	answer       strings.Builder
	tools        []conversation.ToolCall
	error        string
	provider     string
	keepProvider bool
}

func (o *turnOutput) record(event chatEvent) {
	switch event.Type {
	case "assistant_delta":
		o.answer.WriteString(event.Text)
	case "tool_start":
		o.tools = append(o.tools, event.ToolCall)
	case "tool_result":
		for i := range o.tools {
			if o.tools[i].ID == event.ID {
				o.tools[i] = event.ToolCall
				return
			}
		}
		o.tools = append(o.tools, event.ToolCall)
	case "error":
		o.error = event.Message
		if o.error == "" {
			o.error = "分析失败，请重试"
		}
	}
}

func (o *turnOutput) result() conversation.TurnResult {
	for i := range o.tools {
		if o.tools[i].Result == nil {
			o.tools[i].Result = json.RawMessage(`{"error":"调用已中断"}`)
			ok := false
			o.tools[i].OK = &ok
		}
	}
	return conversation.TurnResult{Answer: o.answer.String(), Tools: o.tools, Error: o.error,
		ProviderSessionID: o.provider, KeepProviderSession: o.keepProvider}
}

func forwardAgentStream(w http.ResponseWriter, flusher http.Flusher, resp *http.Response, output *turnOutput) bool {
	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 32<<10), 4<<20)
	for scanner.Scan() {
		data, found := strings.CutPrefix(scanner.Text(), "data: ")
		if !found {
			continue
		}
		var event chatEvent
		if err := json.Unmarshal([]byte(data), &event); err != nil {
			break
		}
		switch event.Type {
		case "done":
			output.provider = event.ProviderSessionID
			return true
		case "assistant_delta", "tool_start", "tool_result", "error":
			output.record(event)
			if _, err := fmt.Fprintf(w, "data: %s\n\n", data); err != nil {
				return false
			}
			flusher.Flush()
		}
	}
	if output.error == "" {
		output.error = "分析连接中断，请重试"
		writeChatEvent(w, flusher, chatEvent{Type: "error", Message: output.error})
	}
	return false
}

func writeChatEvent(w http.ResponseWriter, flusher http.Flusher, event chatEvent) {
	data, err := json.Marshal(event)
	if err == nil {
		_, _ = fmt.Fprintf(w, "data: %s\n\n", data)
		flusher.Flush()
	}
}

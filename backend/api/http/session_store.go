package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"shop-assistent/backend/application/conversation"
)

type sessionRequest struct {
	ConversationID string                  `json:"conversation_id"`
	Key            conversation.SessionKey `json:"key"`
}

func readSessionRequest(w http.ResponseWriter, r *http.Request, req *sessionRequest, body any) (string, bool) {
	// The run ID is an unguessable token passed only from Go to the Agent.
	runID, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok || len(runID) < 20 || len(runID) > 100 {
		fail(w, http.StatusUnauthorized, errors.New("需要有效的分析请求凭证"))
		return "", false
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<20))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(body); err != nil || decoder.Decode(new(any)) != io.EOF ||
		req.ConversationID == "" || len(req.ConversationID) > 100 || req.Key.SessionID == "" || len(req.Key.SessionID) > 200 || len(req.Key.Subpath) > 512 {
		fail(w, http.StatusBadRequest, errors.New("会话记录请求无效"))
		return "", false
	}
	return runID, true
}

func (h *Handler) appendSession(w http.ResponseWriter, r *http.Request) {
	var request struct {
		sessionRequest
		Entries []json.RawMessage `json:"entries"`
	}
	runID, ok := readSessionRequest(w, r, &request.sessionRequest, &request)
	if !ok {
		return
	}
	if len(request.Entries) == 0 {
		fail(w, http.StatusBadRequest, errors.New("会话记录不能为空"))
		return
	}
	for _, raw := range request.Entries {
		var entry struct {
			Type string `json:"type"`
		}
		if err := json.Unmarshal(raw, &entry); err != nil || entry.Type == "" {
			fail(w, http.StatusBadRequest, errors.New("会话记录格式无效"))
			return
		}
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	if err := h.conversations.AppendSession(ctx, request.ConversationID, runID, request.Key, request.Entries); err != nil {
		failConversation(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) loadSession(w http.ResponseWriter, r *http.Request) {
	var request sessionRequest
	runID, ok := readSessionRequest(w, r, &request, &request)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	entries, err := h.conversations.LoadSession(ctx, request.ConversationID, runID, request.Key)
	if err != nil {
		failConversation(w, err)
		return
	}
	writeJSON(w, http.StatusOK, struct {
		Entries []json.RawMessage `json:"entries"`
	}{Entries: entries})
}

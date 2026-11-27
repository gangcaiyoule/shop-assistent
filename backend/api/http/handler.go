package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"shop-assistent/backend/application/diagnosis"
)

type Handler struct {
	service  *diagnosis.Service
	agentURL string
	client   *http.Client
}

func New(service *diagnosis.Service, agentURL string) *Handler {
	return &Handler{service: service, agentURL: strings.TrimRight(agentURL, "/"), client: &http.Client{Timeout: 0}}
}

func (h *Handler) Routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	mux.HandleFunc("GET /api/scenarios", h.scenarios)
	mux.HandleFunc("POST /api/scenarios/{id}/stockout-correction", h.correction)
	mux.HandleFunc("GET /api/series", h.series)
	mux.HandleFunc("POST /api/chat", h.chat)
	mux.HandleFunc("POST /internal/tools/{name}", h.tool)
	return mux
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
func fail(w http.ResponseWriter, status int, err error) {
	writeJSON(w, status, map[string]string{"error": err.Error()})
}

func decode(r *http.Request, target any) error {
	decoder := json.NewDecoder(io.LimitReader(r.Body, 32*1024))
	decoder.DisallowUnknownFields()
	return decoder.Decode(target)
}

func (h *Handler) scenarios(w http.ResponseWriter, r *http.Request) {
	v, err := h.service.Scenarios(r.Context())
	if err != nil {
		fail(w, 500, err)
		return
	}
	writeJSON(w, 200, v)
}

func (h *Handler) correction(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Enabled bool `json:"enabled"`
	}
	if err := decode(r, &body); err != nil {
		fail(w, 400, err)
		return
	}
	if err := h.service.SetStockoutCorrection(r.Context(), r.PathValue("id"), body.Enabled); err != nil {
		fail(w, 400, err)
		return
	}
	writeJSON(w, 200, map[string]any{"enabled": body.Enabled})
}

func (h *Handler) series(w http.ResponseWriter, r *http.Request) {
	q := diagnosis.Query{ScenarioID: r.URL.Query().Get("scenario_id"), Product: r.URL.Query().Get("product"), StartDate: r.URL.Query().Get("start_date"), EndDate: r.URL.Query().Get("end_date")}
	v, err := h.service.Sales(r.Context(), q)
	if err != nil {
		fail(w, 400, err)
		return
	}
	writeJSON(w, 200, v)
}

func (h *Handler) tool(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	var result any
	var err error
	if name == "compare_periods" {
		var q diagnosis.CompareQuery
		if err = decode(r, &q); err == nil {
			result, err = h.service.Compare(ctx, q)
		}
	} else {
		var q diagnosis.Query
		if err = decode(r, &q); err == nil {
			switch name {
			case "query_sales":
				result, err = h.service.Sales(ctx, q)
			case "query_promotion":
				result, err = h.service.Promotions(ctx, q)
			case "query_inventory":
				result, err = h.service.Inventory(ctx, q)
			case "query_context":
				result, err = h.service.Context(ctx, q)
			default:
				fail(w, 404, fmt.Errorf("未知工具 %q", name))
				return
			}
		}
	}
	if err != nil {
		fail(w, 400, err)
		return
	}
	writeJSON(w, 200, result)
}

func (h *Handler) chat(w http.ResponseWriter, r *http.Request) {
	var input struct {
		ScenarioID string `json:"scenario_id"`
		Message    string `json:"message"`
	}
	if err := decode(r, &input); err != nil {
		fail(w, 400, err)
		return
	}
	input.Message = strings.TrimSpace(input.Message)
	if input.ScenarioID == "" || input.Message == "" || len([]rune(input.Message)) > 1000 {
		fail(w, 400, fmt.Errorf("场景和 1-1000 字的问题不能为空"))
		return
	}
	scenarios, err := h.service.Scenarios(r.Context())
	if err != nil {
		fail(w, 500, err)
		return
	}
	found := false
	for _, s := range scenarios {
		if s.ID == input.ScenarioID {
			found = true
			break
		}
	}
	if !found {
		fail(w, 400, fmt.Errorf("场景不存在"))
		return
	}
	data, _ := json.Marshal(input)
	req, err := http.NewRequestWithContext(r.Context(), http.MethodPost, h.agentURL+"/run", bytes.NewReader(data))
	if err != nil {
		fail(w, 500, err)
		return
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := h.client.Do(req)
	if err != nil {
		fail(w, 503, fmt.Errorf("Agent Runtime 不可用：%w", err))
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
		fail(w, 502, fmt.Errorf("Agent Runtime 返回 %d：%s", resp.StatusCode, strings.TrimSpace(string(body))))
		return
	}
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Accel-Buffering", "no")
	flusher, ok := w.(http.Flusher)
	if !ok {
		fail(w, 500, fmt.Errorf("服务器不支持流式输出"))
		return
	}
	buffer := make([]byte, 4096)
	for {
		n, readErr := resp.Body.Read(buffer)
		if n > 0 {
			if _, writeErr := w.Write(buffer[:n]); writeErr != nil {
				return
			}
			flusher.Flush()
		}
		if readErr != nil {
			return
		}
	}
}

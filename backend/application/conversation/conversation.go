package conversation

import (
	"context"
	"encoding/json"
	"errors"
	"time"
)

var (
	ErrScenarioNotFound = errors.New("场景不存在")
	ErrNotFound         = errors.New("对话不存在")
	ErrBusy             = errors.New("当前对话正在分析，请稍后重试")
	ErrRunInactive      = errors.New("分析请求已结束或无权访问会话记录")
)

type Conversation struct {
	ID         string `json:"id"`
	ScenarioID string `json:"scenario_id"`
	Turns      []Turn `json:"turns"`
}

type ToolCall struct {
	ID     string          `json:"call_id,omitempty"`
	Tool   string          `json:"tool,omitempty"`
	Input  json.RawMessage `json:"input,omitempty"`
	Result json.RawMessage `json:"result,omitempty"`
	OK     *bool           `json:"ok,omitempty"`
}

type Turn struct {
	Question string     `json:"question"`
	Answer   string     `json:"answer"`
	Tools    []ToolCall `json:"tools"`
	Error    string     `json:"error,omitempty"`
	Finished bool       `json:"finished"`
}

type Message struct {
	Role string `json:"role"`
	Text string `json:"text"`
}

type Run struct {
	ConversationID    string    `json:"conversation_id"`
	ID                string    `json:"run_id"`
	ScenarioID        string    `json:"scenario_id"`
	Message           string    `json:"message"`
	ProviderSessionID string    `json:"provider_session_id,omitempty"`
	PendingMessages   []Message `json:"pending_messages,omitempty"`
}

type TurnResult struct {
	Answer              string
	Tools               []ToolCall
	Error               string
	ProviderSessionID   string
	KeepProviderSession bool
}

type SessionKey struct {
	SessionID string `json:"session_id"`
	Subpath   string `json:"subpath,omitempty"`
}

type Store interface {
	CreateConversation(ctx context.Context, scenarioID string) (Conversation, error)
	GetConversation(ctx context.Context, id string) (Conversation, error)
	BeginTurn(ctx context.Context, id, question string, lease time.Duration) (Run, error)
	FinishTurn(ctx context.Context, run Run, result TurnResult) error
	AppendSession(ctx context.Context, conversationID, runID string, key SessionKey, entries []json.RawMessage) error
	LoadSession(ctx context.Context, conversationID, runID string, key SessionKey) ([]json.RawMessage, error)
}

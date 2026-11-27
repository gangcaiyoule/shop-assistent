package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"reflect"
	"testing"
	"time"

	"shop-assistent/backend/application/conversation"
)

func TestConversationResumesOnlyMirroredTurns(t *testing.T) {
	dsn := os.Getenv("SHOP_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set SHOP_TEST_DATABASE_URL to a PostgreSQL test database")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	repo, err := Open(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(repo.Close)
	created, err := repo.CreateConversation(ctx, "promo")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := repo.db.Exec(context.Background(), `DELETE FROM conversations WHERE id = $1`, created.ID); err != nil {
			t.Error(err)
		}
	})
	begin := func(message string) conversation.Run {
		t.Helper()
		run, err := repo.BeginTurn(ctx, created.ID, message, time.Minute)
		if err != nil {
			t.Fatal(err)
		}
		return run
	}
	finish := func(run conversation.Run, result conversation.TurnResult) {
		t.Helper()
		if err := repo.FinishTurn(ctx, run, result); err != nil {
			t.Fatal(err)
		}
	}
	key := conversation.SessionKey{SessionID: "88317ba4-5229-4aa6-b99c-26e39146606b"}
	first := begin("这周冰拿铁怎么样？")
	if first.ProviderSessionID != "" || len(first.PendingMessages) != 0 {
		t.Fatalf("new conversation inherited context: %+v", first)
	}
	if _, err := repo.BeginTurn(ctx, created.ID, "同时发送", time.Minute); !errors.Is(err, conversation.ErrBusy) {
		t.Fatalf("concurrent turn should be rejected: %v", err)
	}
	batch := []json.RawMessage{
		json.RawMessage(`{"type":"user","uuid":"user-1"}`),
		json.RawMessage(`{"type":"assistant","uuid":"assistant-1"}`),
		json.RawMessage(`{"type":"summary"}`),
	}
	for range 2 {
		if err := repo.AppendSession(ctx, created.ID, first.ID, key, batch); err != nil {
			t.Fatal(err)
		}
	}
	finish(first, conversation.TurnResult{Answer: "初步判断与促销有关", ProviderSessionID: key.SessionID})
	if _, err := repo.LoadSession(ctx, created.ID, first.ID, key); !errors.Is(err, conversation.ErrRunInactive) {
		t.Fatalf("finished turn should lose its store access: %v", err)
	}

	offline := begin("我补记了库存")
	if offline.ProviderSessionID != key.SessionID || len(offline.PendingMessages) != 0 {
		t.Fatalf("already mirrored messages should not be replayed: %+v", offline)
	}
	finish(offline, conversation.TurnResult{Error: "Agent Runtime 不可用", KeepProviderSession: true})

	second := begin("请重新判断")
	wantPending := []conversation.Message{{Role: "user", Text: offline.Message}}
	if second.ProviderSessionID != key.SessionID || !reflect.DeepEqual(second.PendingMessages, wantPending) {
		t.Fatalf("resume should carry only the message missed by the SDK: %+v", second)
	}
	entries, err := repo.LoadSession(ctx, created.ID, second.ID, key)
	if err != nil || len(entries) != len(batch) {
		t.Fatalf("expected exactly one durable copy of the original batch, got %d: %v", len(entries), err)
	}
	// A terminal event alone cannot move the binding or the message watermark.
	finish(second, conversation.TurnResult{Answer: "库存成为更强的线索", ProviderSessionID: key.SessionID})

	fallback := begin("为什么？")
	wantFallback := []conversation.Message{
		{Role: "user", Text: first.Message},
		{Role: "assistant", Text: "初步判断与促销有关"},
		{Role: "user", Text: offline.Message},
		{Role: "user", Text: second.Message},
		{Role: "assistant", Text: "库存成为更强的线索"},
	}
	if fallback.ProviderSessionID != "" || !reflect.DeepEqual(fallback.PendingMessages, wantFallback) {
		t.Fatalf("should rebuild history in order from finished turns: %+v", fallback)
	}
	finish(fallback, conversation.TurnResult{Error: "分析中断"})
	history, err := repo.GetConversation(ctx, created.ID)
	if err != nil || len(history.Turns) != 4 || history.Turns[2].Answer != "库存成为更强的线索" {
		t.Fatalf("expected stored answers independently of SDK state: %+v, %v", history, err)
	}
}

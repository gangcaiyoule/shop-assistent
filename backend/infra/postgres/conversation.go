package postgres

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"shop-assistent/backend/application/conversation"
)

var conversationSchema = []string{
	`CREATE TABLE IF NOT EXISTS conversations (
		id text PRIMARY KEY,
		scenario_id text NOT NULL REFERENCES scenarios(id),
		provider_session_id text,
		provider_turn_id bigint NOT NULL DEFAULT 0,
		active_run_id text,
		active_until timestamptz
	)`,
	`CREATE TABLE IF NOT EXISTS conversation_turns (
		id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
		conversation_id text NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
		run_id text NOT NULL UNIQUE,
		question text NOT NULL,
		answer text NOT NULL DEFAULT '',
		tools jsonb NOT NULL DEFAULT '[]',
		error text NOT NULL DEFAULT '',
		finished_at timestamptz
	)`,
	`CREATE INDEX IF NOT EXISTS conversation_turns_history_idx ON conversation_turns (conversation_id, id DESC)`,
	`CREATE TABLE IF NOT EXISTS conversation_session_entries (
		ordinal bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
		conversation_id text NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
		run_id text NOT NULL REFERENCES conversation_turns(run_id) ON DELETE CASCADE,
		provider_session_id text NOT NULL,
		subpath text NOT NULL DEFAULT '',
		entry_uuid text,
		batch_digest text NOT NULL,
		batch_position bigint NOT NULL,
		payload jsonb NOT NULL,
		UNIQUE (run_id, provider_session_id, subpath, batch_digest, batch_position)
	)`,
	`CREATE UNIQUE INDEX IF NOT EXISTS conversation_session_entries_uuid_idx
		ON conversation_session_entries (conversation_id, provider_session_id, subpath, entry_uuid) WHERE entry_uuid IS NOT NULL`,
	`CREATE INDEX IF NOT EXISTS conversation_session_entries_load_idx
		ON conversation_session_entries (conversation_id, provider_session_id, subpath, ordinal)`,
}

func (r *Repository) CreateConversation(ctx context.Context, scenarioID string) (conversation.Conversation, error) {
	c := conversation.Conversation{Turns: []conversation.Turn{}}
	err := r.db.QueryRow(ctx, `INSERT INTO conversations (id, scenario_id)
		SELECT $1, id FROM scenarios WHERE id = $2 RETURNING id, scenario_id`, rand.Text(), scenarioID).Scan(&c.ID, &c.ScenarioID)
	if errors.Is(err, pgx.ErrNoRows) {
		return c, conversation.ErrScenarioNotFound
	}
	return c, err
}

func (r *Repository) GetConversation(ctx context.Context, id string) (conversation.Conversation, error) {
	c := conversation.Conversation{ID: id, Turns: []conversation.Turn{}}
	err := r.db.QueryRow(ctx, `SELECT scenario_id FROM conversations WHERE id = $1`, id).Scan(&c.ScenarioID)
	if errors.Is(err, pgx.ErrNoRows) {
		return c, conversation.ErrNotFound
	}
	if err != nil {
		return c, err
	}
	rows, err := r.db.Query(ctx, `SELECT question, answer, tools, error, finished_at IS NOT NULL FROM (
		SELECT id, question, answer, tools, error, finished_at FROM conversation_turns
		WHERE conversation_id = $1 ORDER BY id DESC LIMIT 50
	) AS history ORDER BY id`, id)
	if err != nil {
		return c, err
	}
	defer rows.Close()
	for rows.Next() {
		var turn conversation.Turn
		if err := rows.Scan(&turn.Question, &turn.Answer, &turn.Tools, &turn.Error, &turn.Finished); err != nil {
			return c, err
		}
		c.Turns = append(c.Turns, turn)
	}
	return c, rows.Err()
}

func (r *Repository) BeginTurn(ctx context.Context, id, question string, lease time.Duration) (conversation.Run, error) {
	run := conversation.Run{ID: rand.Text(), ConversationID: id, Message: question}
	tx, err := r.db.Begin(ctx)
	if err != nil {
		return run, err
	}
	defer tx.Rollback(ctx)
	var activeID string
	var busy bool
	var syncedThrough int64
	err = tx.QueryRow(ctx, `SELECT scenario_id, COALESCE(active_run_id, ''), COALESCE(active_until > clock_timestamp(), false),
		COALESCE(provider_session_id, ''), provider_turn_id FROM conversations WHERE id = $1 FOR UPDATE`, id).
		Scan(&run.ScenarioID, &activeID, &busy, &run.ProviderSessionID, &syncedThrough)
	if errors.Is(err, pgx.ErrNoRows) {
		return run, conversation.ErrNotFound
	}
	if err != nil {
		return run, err
	}
	if busy {
		return run, conversation.ErrBusy
	}
	if activeID != "" {
		// An expired request can no longer append to the transcript.
		if _, err = tx.Exec(ctx, `UPDATE conversation_turns SET error = '上次分析中断', finished_at = now() WHERE run_id = $1`, activeID); err != nil {
			return run, err
		}
		if _, err = tx.Exec(ctx, `DELETE FROM conversation_session_entries WHERE run_id = $1`, activeID); err != nil {
			return run, err
		}
		run.ProviderSessionID = ""
	}
	if run.ProviderSessionID != "" {
		var mirrored bool
		err = tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM conversation_session_entries
			WHERE conversation_id = $1 AND provider_session_id = $2 AND subpath = '')`, id, run.ProviderSessionID).Scan(&mirrored)
		if err != nil {
			return run, err
		}
		if !mirrored {
			run.ProviderSessionID = ""
		}
	}
	if run.ProviderSessionID == "" {
		syncedThrough = 0
	}
	run.PendingMessages, err = loadContext(ctx, tx, id, syncedThrough)
	if err != nil {
		return run, err
	}
	if _, err = tx.Exec(ctx, `INSERT INTO conversation_turns (conversation_id, run_id, question) VALUES ($1, $2, $3)`, id, run.ID, question); err != nil {
		return run, err
	}
	_, err = tx.Exec(ctx, `UPDATE conversations SET active_run_id = $2, active_until = clock_timestamp() + $3::bigint * interval '1 second',
		provider_session_id = NULLIF($4, ''), provider_turn_id = $5 WHERE id = $1`, id, run.ID, int64(lease/time.Second), run.ProviderSessionID, syncedThrough)
	if err != nil {
		return run, err
	}
	return run, tx.Commit(ctx)
}

func loadContext(ctx context.Context, tx pgx.Tx, id string, syncedThrough int64) ([]conversation.Message, error) {
	rows, err := tx.Query(ctx, `SELECT question, CASE WHEN error = '' THEN answer ELSE '' END FROM conversation_turns
		WHERE conversation_id = $1 AND id > $2 AND finished_at IS NOT NULL ORDER BY id DESC LIMIT 12`, id, syncedThrough)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var messages []conversation.Message
	remaining := 12_000
	for rows.Next() {
		var question, answer string
		if err := rows.Scan(&question, &answer); err != nil {
			return nil, err
		}
		remaining -= utf8.RuneCountInString(question)
		if remaining < 0 {
			break
		}
		if text := []rune(answer); len(text) > 0 && remaining > 0 {
			text = text[:min(len(text), remaining)]
			messages = append(messages, conversation.Message{Role: "assistant", Text: string(text)})
			remaining -= len(text)
		}
		messages = append(messages, conversation.Message{Role: "user", Text: question})
	}
	slices.Reverse(messages)
	return messages, rows.Err()
}

func (r *Repository) FinishTurn(ctx context.Context, run conversation.Run, result conversation.TurnResult) error {
	tx, err := r.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var locked bool
	err = tx.QueryRow(ctx, `SELECT true FROM conversations WHERE id = $1 AND active_run_id = $2 FOR UPDATE`, run.ConversationID, run.ID).Scan(&locked)
	if errors.Is(err, pgx.ErrNoRows) {
		return conversation.ErrRunInactive
	}
	if err != nil {
		return err
	}
	if result.Tools == nil {
		result.Tools = []conversation.ToolCall{}
	}
	var turnID int64
	err = tx.QueryRow(ctx, `UPDATE conversation_turns SET answer = $2, tools = $3, error = $4, finished_at = now()
		WHERE run_id = $1 RETURNING id`, run.ID, result.Answer, result.Tools, result.Error).Scan(&turnID)
	if err != nil {
		return err
	}
	var durable bool
	provider := result.ProviderSessionID
	if result.Error == "" && provider != "" && (run.ProviderSessionID == "" || run.ProviderSessionID == provider) {
		err = tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM conversation_session_entries
			WHERE conversation_id = $1 AND run_id = $2 AND provider_session_id = $3 AND subpath = '')`, run.ConversationID, run.ID, provider).Scan(&durable)
		if err != nil {
			return err
		}
	}
	if !durable {
		provider, turnID = "", 0
		if _, err = tx.Exec(ctx, `DELETE FROM conversation_session_entries WHERE run_id = $1`, run.ID); err != nil {
			return err
		}
	}
	// The transcript and its message watermark advance together, after the SDK has flushed.
	_, err = tx.Exec(ctx, `UPDATE conversations SET active_run_id = NULL, active_until = NULL,
		provider_session_id = CASE WHEN $2 THEN provider_session_id ELSE NULLIF($3, '') END,
		provider_turn_id = CASE WHEN $2 THEN provider_turn_id ELSE $4 END WHERE id = $1`,
		run.ConversationID, result.KeepProviderSession, provider, turnID)
	if err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (r *Repository) AppendSession(ctx context.Context, id, runID string, key conversation.SessionKey, entries []json.RawMessage) error {
	batch, err := json.Marshal(entries)
	if err != nil {
		return err
	}
	tx, err := r.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var locked bool
	err = tx.QueryRow(ctx, `SELECT true FROM conversations WHERE id = $1 AND active_run_id = $2 AND active_until > clock_timestamp() FOR UPDATE`, id, runID).Scan(&locked)
	if errors.Is(err, pgx.ErrNoRows) {
		return conversation.ErrRunInactive
	}
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `INSERT INTO conversation_session_entries
		(conversation_id, run_id, provider_session_id, subpath, entry_uuid, batch_digest, batch_position, payload)
		SELECT $1, $2, $3, $4, NULLIF(value->>'uuid', ''), $5, pos, value
		FROM jsonb_array_elements($6::jsonb) WITH ORDINALITY AS entry(value, pos) ORDER BY pos
		ON CONFLICT DO NOTHING`, id, runID, key.SessionID, key.Subpath, fmt.Sprintf("%x", sha256.Sum256(batch)), batch)
	if err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (r *Repository) LoadSession(ctx context.Context, id, runID string, key conversation.SessionKey) ([]json.RawMessage, error) {
	var entries []json.RawMessage
	err := r.db.QueryRow(ctx, `SELECT (
		SELECT jsonb_agg(entry.payload ORDER BY entry.ordinal) FROM conversation_session_entries AS entry
		WHERE entry.conversation_id = c.id AND entry.provider_session_id = c.provider_session_id
		  AND entry.provider_session_id = $3 AND entry.subpath = $4 AND entry.run_id <> $2
	) FROM conversations AS c WHERE c.id = $1 AND c.active_run_id = $2 AND c.active_until > clock_timestamp()`,
		id, runID, key.SessionID, key.Subpath).Scan(&entries)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, conversation.ErrRunInactive
	}
	return entries, err
}

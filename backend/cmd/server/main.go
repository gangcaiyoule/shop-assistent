package main

import (
	"context"
	"log"
	"net/http"
	"os"
	"time"

	httpapi "shop-assistent/backend/api/http"
	"shop-assistent/backend/application/diagnosis"
	"shop-assistent/backend/infra/postgres"
)

func env(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}

func main() {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	repo, err := postgres.Open(ctx, env("DATABASE_URL", "postgres://shop:shop_dev_only@127.0.0.1:55432/shop_assistant?sslmode=disable"))
	if err != nil {
		log.Fatalf("database: %v", err)
	}
	defer repo.Close()
	handler := httpapi.New(diagnosis.New(repo), repo, env("AGENT_URL", "http://127.0.0.1:8787"))
	server := &http.Server{Addr: env("LISTEN_ADDR", "127.0.0.1:8088"), Handler: handler.Routes(), ReadHeaderTimeout: 5 * time.Second}
	log.Printf("shop backend listening on %s", server.Addr)
	log.Fatal(server.ListenAndServe())
}

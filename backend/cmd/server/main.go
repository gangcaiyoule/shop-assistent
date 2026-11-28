package main

import (
	"context"
	"flag"
	"log"
	"net"
	"net/http"
	"time"

	httpapi "shop-assistent/backend/api/http"
	"shop-assistent/backend/application/diagnosis"
	"shop-assistent/backend/infra/postgres"
)

func main() {
	configPath := flag.String("config", "", "path to backend config (default config.json in the working directory)")
	flag.Parse()
	config, err := loadConfig(*configPath)
	if err != nil {
		log.Fatalf("configuration: %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	repo, err := postgres.Open(ctx, config.DatabaseURL)
	if err != nil {
		log.Fatalf("database: %v", err)
	}
	defer repo.Close()
	handler := httpapi.New(diagnosis.New(repo), repo, config.AgentURL)
	server := &http.Server{Addr: config.ListenAddr, Handler: handler.Routes(), ReadHeaderTimeout: 5 * time.Second}
	listener, err := net.Listen("tcp", server.Addr)
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("shop backend listening on %s", listener.Addr())
	log.Fatal(server.Serve(listener))
}

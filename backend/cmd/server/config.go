package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
)

type serverConfig struct {
	ListenAddr  string `json:"listenAddr"`
	DatabaseURL string `json:"databaseURL"`
	AgentURL    string `json:"-"`
}

func loadConfig(path string) (serverConfig, error) {
	config := serverConfig{
		ListenAddr:  os.Getenv("LISTEN_ADDR"),
		DatabaseURL: os.Getenv("DATABASE_URL"),
		AgentURL:    os.Getenv("AGENT_URL"),
	}
	if path == "" && config.ListenAddr != "" && config.DatabaseURL != "" && config.AgentURL != "" {
		return config, nil
	}
	if path == "" {
		path = "config.json"
	}

	var local serverConfig
	if err := readConfig(path, &local); err != nil {
		return config, err
	}
	if config.ListenAddr == "" {
		config.ListenAddr = local.ListenAddr
	}
	if config.DatabaseURL == "" {
		config.DatabaseURL = local.DatabaseURL
	}
	if config.ListenAddr == "" || config.DatabaseURL == "" {
		return config, fmt.Errorf("%s: listenAddr and databaseURL must be configured", path)
	}
	if config.AgentURL == "" {
		agentPath := filepath.Join(filepath.Dir(path), "..", "agent", "config.json")
		var agent struct {
			Port int `json:"port"`
		}
		if err := readConfig(agentPath, &agent); err != nil {
			return config, err
		}
		if agent.Port < 1 || agent.Port > 65535 {
			return config, fmt.Errorf("%s: port must be between 1 and 65535", agentPath)
		}
		config.AgentURL = fmt.Sprintf("http://127.0.0.1:%d", agent.Port)
	}
	return config, nil
}

func readConfig(path string, target any) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(data, target); err != nil {
		return fmt.Errorf("%s: %w", path, err)
	}
	return nil
}

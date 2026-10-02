package main

import (
	"context"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"
)

var version = "0.2.0-dev.1"
var revision = "development"

func env(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}

func main() {
	state := env("AIAS_STATE", "/state")
	auth, err := NewAuth(state, os.Getenv("AIAS_PUBLIC_DOMAIN"))
	if err != nil {
		log.Fatal(err)
	}
	driver := NewDockerDriver(env("AIAS_COMPOSE", "/opt/aias/compose.yaml"))
	manager, err := NewManager(state, driver)
	if err != nil {
		log.Fatal(err)
	}
	app := &App{manager: manager, auth: auth, webDir: env("AIAS_WEB", "/web"), outDir: env("AIAS_OUT", "/out"), inventoryPath: env("AIAS_HARDWARE_FILE", "/host/hardware.json"), client: &http.Client{Timeout: 20 * time.Second}}
	manager.resources = func() Resources { return resourcesFromInventory(hardwareInventory(app.inventoryPath, state, GPU{})) }
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer cancel()
	go app.background(ctx)
	server := &http.Server{Addr: env("AIAS_LISTEN", "0.0.0.0:11400"), Handler: app, ReadHeaderTimeout: 10 * time.Second, IdleTimeout: 2 * time.Minute, MaxHeaderBytes: 32 << 10}
	go func() {
		<-ctx.Done()
		shutdown, stop := context.WithTimeout(context.Background(), 30*time.Second)
		defer stop()
		server.Shutdown(shutdown)
	}()
	log.Printf("AIAS %s listening on %s; administrator key is stored in %s/admin-key", version, server.Addr, state)
	if err = server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}

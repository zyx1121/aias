package main

import (
	"encoding/json"
	"flag"
	"log"
	"os"
)

func platformConfig() error {
	path := flag.String("config", "", "Native service configuration file")
	flag.Parse()
	if *path != "" {
		data, err := os.ReadFile(*path)
		if err != nil {
			return err
		}
		var values map[string]string
		if err = json.Unmarshal(data, &values); err != nil {
			return err
		}
		for _, key := range []string{"AIAS_STATE", "AIAS_OUT", "AIAS_WEB", "AIAS_LISTEN", "AIAS_PYTHON", "AIAS_OPENVINO_WORKER", "AIAS_OPENVINO_PROBE", "AIAS_HARDWARE_FILE", "AIAS_NODE_FILE", "AIAS_LOG_FILE"} {
			if value := values[key]; value != "" {
				os.Setenv(key, value)
			}
		}
	}
	if path := os.Getenv("AIAS_NODE_FILE"); path != "" {
		data, err := os.ReadFile(path)
		if err != nil && !os.IsNotExist(err) {
			return err
		}
		if err == nil {
			var node struct {
				Domain string `json:"domain"`
			}
			if err = json.Unmarshal(data, &node); err != nil {
				return err
			}
			os.Setenv("AIAS_PUBLIC_DOMAIN", node.Domain)
		}
	}
	if path := os.Getenv("AIAS_LOG_FILE"); path != "" {
		file, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0600)
		if err != nil {
			return err
		}
		log.SetOutput(file)
	}
	return nil
}

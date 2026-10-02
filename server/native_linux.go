package main

import "errors"

func newNativeDriver(string) (Driver, error) {
	return nil, errors.New("native OpenVINO requires Windows")
}

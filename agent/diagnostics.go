package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os/exec"
	"strings"
	"syscall"
)

// Never echo API bodies, command output, IPs or configuration into the panel.
type connectFailure struct {
	message string
	cause   error
}

func (e *connectFailure) Error() string { return e.message }
func (e *connectFailure) Unwrap() error { return e.cause }

// Keep the public API error generic. Only the connection log needs the reason.
type unavailableAPI struct {
	status int
	cause  error
}

func (e *unavailableAPI) Error() string {
	return "Сервер недоступен. Повторите попытку"
}

func diagnosticReason(err error) string {
	var response *apiError
	var unavailable *unavailableAPI
	var timeout net.Error
	var cmd *exec.ExitError
	switch {
	case errors.As(err, &response):
		return fmt.Sprintf("API отклонил запрос (HTTP %d)", response.Code)
	case errors.As(err, &unavailable):
		if unavailable.status != 0 {
			if unavailable.status >= 200 && unavailable.status < 300 {
				return fmt.Sprintf("некорректный ответ API (HTTP %d)", unavailable.status)
			}
			return fmt.Sprintf("ошибка API (HTTP %d)", unavailable.status)
		}
		if unavailable.cause != nil {
			return diagnosticReason(unavailable.cause)
		}
		return "нет ответа API"
	case errors.Is(err, context.Canceled):
		return "операция отменена"
	case errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &timeout) && timeout.Timeout()):
		return "истекло время ожидания"
	case errors.Is(err, syscall.ECONNREFUSED):
		return "соединение отклонено"
	case errors.Is(err, syscall.EADDRINUSE):
		return "порт занят"
	case errors.Is(err, syscall.EADDRNOTAVAIL):
		return "адрес недоступен на роутере"
	case errors.Is(err, syscall.ENETUNREACH):
		return "нет маршрута до сети"
	case errors.Is(err, syscall.EHOSTUNREACH):
		return "узел недоступен"
	case errors.Is(err, syscall.ENOSPC):
		return "нет места на накопителе"
	case errors.Is(err, syscall.EACCES):
		return "нет прав доступа"
	}
	text := err.Error()
	for _, known := range []string{
		"Приоритеты ip rule 51/52 заняты другим ПО", "Нет свободной таблицы маршрутизации 20513–20528",
		"Нужен компонент TUN", "LAN IPv4 не принадлежит выбранному интерфейсу", "IPv4 forwarding выключен",
		"Сервер вернул неполные настройки транспорта", "Неполный WG-конфиг", "DNS: укажите IPv4 адреса через запятую", "DNS: нужно от 1 до 3 адресов",
		"Транспорт завершился до готовности", "Транспорт завершился", "Шлюз туннеля недоступен",
	} {
		if strings.Contains(text, known) {
			return known
		}
	}
	tool := ""
	for _, name := range []string{"ip6tables", "iptables", "ipset", "RTNETLINK"} {
		if strings.Contains(text, name) {
			tool = name + " — "
			break
		}
	}
	for _, item := range [][2]string{
		{"No chain/target/match", "отсутствует цепочка или модуль фильтрации"},
		{"Couldn't load match", "не загружен модуль фильтрации"},
		{"Table does not exist", "недоступна таблица фильтрации"},
		{"File exists", "запись уже существует"},
		{"Operation not permitted", "операция запрещена"},
		{"Permission denied", "нет прав доступа"},
		{"Cannot find device", "сетевой интерфейс не найден"},
		{"No such file or directory", "файл или модуль не найден"},
		{"not found", "команда не найдена"},
	} {
		if strings.Contains(text, item[0]) {
			return tool + item[1]
		}
	}
	if errors.As(err, &cmd) {
		return fmt.Sprintf("%sкод завершения %d", tool, cmd.ExitCode())
	}
	return tool + "операция не выполнена"
}

func (a *Agent) connectionFailure(stage string, err error) error {
	var reported *connectFailure
	if err == nil || errors.As(err, &reported) {
		return err
	}
	message := "Ошибка подключения. " + stage + " — " + diagnosticReason(err)
	a.panelLog(message)
	return &connectFailure{message, err}
}

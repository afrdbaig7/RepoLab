package ipc

import (
	"bufio"
	"encoding/json"
	"fmt"
	"net"
	"time"
)

const ProtocolVersion = "repolab.ipc.v2"

// Envelope defines the versioned NDJSON IPC wire message between supervisor and fixture agent.
type Envelope struct {
	Version string            `json:"version"`
	Type    string            `json:"type"`
	RunID   string            `json:"runId"`
	Payload map[string]string `json:"payload,omitempty"`
}

// Server listens on loopback TCP for versioned IPC health/outcome envelopes.
type Server struct {
	listener net.Listener
	Messages chan Envelope
	done     chan struct{}
}

// StartLoopback binds 127.0.0.1:0 and accepts version-checked IPC connections.
func StartLoopback() (*Server, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, fmt.Errorf("ipc loopback listen: %w", err)
	}
	srv := &Server{
		listener: ln,
		Messages: make(chan Envelope, 64),
		done:     make(chan struct{}),
	}
	go srv.acceptLoop()
	return srv, nil
}

func (s *Server) Addr() string {
	return s.listener.Addr().String()
}

func (s *Server) acceptLoop() {
	for {
		conn, err := s.listener.Accept()
		if err != nil {
			select {
			case <-s.done:
				return
			default:
				continue
			}
		}
		go s.handleConn(conn)
	}
}

func (s *Server) handleConn(conn net.Conn) {
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(10 * time.Second))
	scanner := bufio.NewScanner(conn)
	enc := json.NewEncoder(conn)

	for scanner.Scan() {
		var msg Envelope
		if err := json.Unmarshal(scanner.Bytes(), &msg); err != nil {
			_ = enc.Encode(Envelope{
				Version: ProtocolVersion,
				Type:    "error",
				Payload: map[string]string{"error": "malformed IPC frame"},
			})
			return
		}
		if msg.Version != ProtocolVersion {
			_ = enc.Encode(Envelope{
				Version: ProtocolVersion,
				Type:    "version_mismatch",
				RunID:   msg.RunID,
				Payload: map[string]string{
					"expected": ProtocolVersion,
					"received": msg.Version,
				},
			})
			return
		}
		s.Messages <- msg
		_ = enc.Encode(Envelope{
			Version: ProtocolVersion,
			Type:    "ack",
			RunID:   msg.RunID,
			Payload: map[string]string{"ackedType": msg.Type},
		})
	}
}

func (s *Server) Close() error {
	close(s.done)
	return s.listener.Close()
}

// SendEnvelope sends one versioned IPC message and validates the supervisor ack.
func SendEnvelope(addr string, env Envelope) (Envelope, error) {
	conn, err := net.DialTimeout("tcp", addr, 3*time.Second)
	if err != nil {
		return Envelope{}, fmt.Errorf("ipc dial %s: %w", addr, err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(5 * time.Second))

	raw, err := json.Marshal(env)
	if err != nil {
		return Envelope{}, err
	}
	if _, err := conn.Write(append(raw, '\n')); err != nil {
		return Envelope{}, err
	}
	line, err := bufio.NewReader(conn).ReadBytes('\n')
	if err != nil {
		return Envelope{}, err
	}
	var ack Envelope
	if err := json.Unmarshal(line, &ack); err != nil {
		return Envelope{}, err
	}
	if ack.Type == "version_mismatch" {
		return ack, fmt.Errorf("ipc version mismatch: expected %s got %s", ack.Payload["expected"], ack.Payload["received"])
	}
	if ack.Type == "error" {
		return ack, fmt.Errorf("ipc error: %s", ack.Payload["error"])
	}
	return ack, nil
}

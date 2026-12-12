// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package adminext

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"go.uber.org/zap"
)

// ============================================================================
// API Error Types
// ============================================================================

// Stable error codes for the self-owned /api/v2 API. The compatibility layers
// (Prometheus / Tempo / Loki) keep their ecosystem-specific error envelopes.
const (
	CodeInvalidParameter   = "InvalidParameter"
	CodeNotFound           = "ResourceNotFound"
	CodeConflict           = "ResourceInUse"
	CodeUnauthorized       = "AuthFailure.Unauthorized"
	CodeForbidden          = "AuthFailure.Forbidden"
	CodeInternalError      = "InternalError"
	CodeNotImplemented     = "UnsupportedOperation"
	CodeServiceUnavailable = "ResourceUnavailable"
)

// codeForStatus maps an HTTP status to a stable error code. Used when a caller
// writes an error directly without constructing an APIError.
func codeForStatus(status int) string {
	switch status {
	case http.StatusBadRequest:
		return CodeInvalidParameter
	case http.StatusUnauthorized:
		return CodeUnauthorized
	case http.StatusForbidden:
		return CodeForbidden
	case http.StatusNotFound:
		return CodeNotFound
	case http.StatusConflict:
		return CodeConflict
	case http.StatusNotImplemented:
		return CodeNotImplemented
	case http.StatusServiceUnavailable:
		return CodeServiceUnavailable
	default:
		return CodeInternalError
	}
}

// APIError represents a structured API error with HTTP status code.
type APIError struct {
	Status  int    `json:"-"`
	Message string `json:"error"`
	Code    string `json:"code,omitempty"`
}

func (e *APIError) Error() string {
	return e.Message
}

// Common error constructors
func errBadRequest(msg string) *APIError {
	return &APIError{Status: http.StatusBadRequest, Message: msg, Code: CodeInvalidParameter}
}

func errNotFound(msg string) *APIError {
	return &APIError{Status: http.StatusNotFound, Message: msg, Code: CodeNotFound}
}

func errInternal(msg string) *APIError {
	return &APIError{Status: http.StatusInternalServerError, Message: msg, Code: CodeInternalError}
}

func errNotImplemented(msg string) *APIError {
	return &APIError{Status: http.StatusNotImplemented, Message: msg, Code: CodeNotImplemented}
}

func errConflict(msg string) *APIError {
	return &APIError{Status: http.StatusConflict, Message: msg, Code: CodeConflict}
}

// ============================================================================
// Request / Response Helpers
// ============================================================================

// maxQueryLimit is the shared upper bound for list-style query parameters.
const maxQueryLimit = 1000

// parseBoundedInt parses an integer query parameter with explicit bounds.
// Invalid values return an error so handlers can respond 400 instead of silently
// falling back to a default and returning misleading results.
func parseBoundedInt(q url.Values, key string, def, min, max int) (int, error) {
	raw := strings.TrimSpace(q.Get(key))
	if raw == "" {
		return def, nil
	}
	n, err := strconv.Atoi(raw)
	if err != nil {
		return 0, fmt.Errorf("invalid %s: must be an integer", key)
	}
	if n < min || n > max {
		return 0, fmt.Errorf("invalid %s: must be between %d and %d", key, min, max)
	}
	return n, nil
}

// decodeJSON decodes JSON request body into the given struct.
func decodeJSON[T any](r *http.Request) (*T, error) {
	var v T
	if err := json.NewDecoder(r.Body).Decode(&v); err != nil {
		return nil, fmt.Errorf("invalid JSON: %w", err)
	}
	return &v, nil
}

// writeJSONResp writes a JSON response with the given status code. It is the
// single implementation shared by *Extension.writeJSON and *tempoHandlers.writeJSON
// (and any future handler group) so response writing does not depend on the
// *Extension god-object.
func writeJSONResp(logger *zap.Logger, w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)

	if err := json.NewEncoder(w).Encode(data); err != nil {
		logger.Error("Failed to encode JSON response", zap.Error(err))
	}
}

// writeErrorResp writes an error response containing the original "error" field
// plus a stable "code". The optional code overrides the status-derived default.
func writeErrorResp(logger *zap.Logger, w http.ResponseWriter, status int, message string, code ...string) {
	resolved := codeForStatus(status)
	if len(code) > 0 && code[0] != "" {
		resolved = code[0]
	}
	resp := map[string]string{"error": message, "code": resolved}
	// NewRequestIDMiddleware already echoed the id into the response header;
	// reusing it here keeps the body and header consistent without a signature change.
	if rid := w.Header().Get(RequestIDHeader); rid != "" {
		resp["request_id"] = rid
	}
	writeJSONResp(logger, w, status, resp)
}

// writeJSON writes a JSON response with the given status code.
func (e *Extension) writeJSON(w http.ResponseWriter, status int, data any) {
	writeJSONResp(e.logger, w, status, data)
}

// writeError writes an error response.
func (e *Extension) writeError(w http.ResponseWriter, status int, message string) {
	writeErrorResp(e.logger, w, status, message)
}

// handleErrorResp handles APIError or generic error and writes the appropriate
// response. Shared single implementation used by *Extension.handleError and
// *adminHandlers.handleError.
func handleErrorResp(logger *zap.Logger, w http.ResponseWriter, err error) {
	if apiErr, ok := err.(*APIError); ok {
		writeErrorResp(logger, w, apiErr.Status, apiErr.Message, apiErr.Code)
		return
	}
	// Never echo an unwrapped internal error back to the caller; log it instead.
	logger.Error("Unhandled API error", zap.Error(err))
	writeErrorResp(logger, w, http.StatusInternalServerError, "internal server error", CodeInternalError)
}

// handleError handles APIError or generic error and writes appropriate response.
func (e *Extension) handleError(w http.ResponseWriter, err error) {
	handleErrorResp(e.logger, w, err)
}

// ============================================================================
// Response Builders
// ============================================================================

// listResponse creates a standard list response with items and total count.
func listResponse(key string, items any, total int) map[string]any {
	return map[string]any{
		key:     items,
		"total": total,
	}
}

// successResponse creates a standard success response.
func successResponse(message string, extra ...map[string]any) map[string]any {
	resp := map[string]any{
		"success": true,
		"message": message,
	}
	for _, m := range extra {
		for k, v := range m {
			resp[k] = v
		}
	}
	return resp
}

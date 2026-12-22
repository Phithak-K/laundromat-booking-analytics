"use client";

import { useEffect, useRef, useState } from "react";

import { getWebSocketBaseUrl } from "@/lib/api";

export type LiveSocketStatus = "connecting" | "connected" | "offline";

interface LiveMessageEnvelope {
  type?: string;
  collection?: string;
}

function parseEnvelope(raw: string): LiveMessageEnvelope | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null) {
      return parsed as LiveMessageEnvelope;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Subscribe to FastAPI `/ws/live` (bridging MongoDB Change Streams & simulator telemetry).
 * Debounces bursts of events so React views refresh smoothly without redundant fetches.
 */
export function useLiveUpdates(
  onEvent: () => void,
  eventTypes: ReadonlyArray<string> = ["change_stream", "telemetry"]
): LiveSocketStatus {
  const [status, setStatus] = useState<LiveSocketStatus>("connecting");
  const callbackRef = useRef<() => void>(onEvent);
  const eventTypesRef = useRef<ReadonlyArray<string>>(eventTypes);

  useEffect(() => {
    callbackRef.current = onEvent;
  }, [onEvent]);

  useEffect(() => {
    eventTypesRef.current = eventTypes;
  }, [eventTypes]);

  useEffect(() => {
    let closed = false;
    let socket: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let debounceTimer: number | null = null;

    const connect = () => {
      if (closed) {
        return;
      }
      setStatus("connecting");
      try {
        socket = new WebSocket(`${getWebSocketBaseUrl()}/ws/live`);
      } catch {
        setStatus("offline");
        return;
      }

      socket.onopen = () => {
        if (!closed) {
          setStatus("connected");
        }
      };

      socket.onmessage = (event: MessageEvent<unknown>) => {
        if (typeof event.data !== "string") {
          return;
        }
        const envelope = parseEnvelope(event.data);
        if (!envelope?.type || !eventTypesRef.current.includes(envelope.type)) {
          return;
        }
        if (debounceTimer !== null) {
          window.clearTimeout(debounceTimer);
        }
        debounceTimer = window.setTimeout(() => {
          callbackRef.current();
        }, 350);
      };

      socket.onerror = () => {
        if (!closed) {
          setStatus("offline");
        }
      };

      socket.onclose = () => {
        if (closed) {
          return;
        }
        setStatus("offline");
        reconnectTimer = window.setTimeout(connect, 4000);
      };
    };

    connect();

    return () => {
      closed = true;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
      }
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer);
      }
      if (socket && socket.readyState <= WebSocket.OPEN) {
        socket.close();
      }
    };
  }, []);

  return status;
}

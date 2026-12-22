"use client";

import { useEffect, useRef, useState } from "react";

import { getWebSocketBaseUrl } from "@/lib/api";
import type { TelemetryRecordOut } from "@/types/domain";

export type LiveSocketStatus = "connecting" | "connected" | "offline";

interface LiveMessageEnvelope {
  type?: string;
  collection?: string;
  data?: unknown;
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

function isTelemetryRecord(value: unknown): value is TelemetryRecordOut {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.timestamp === "string" &&
    typeof obj.event_type === "string" &&
    typeof obj.drum_rpm === "number" &&
    typeof obj.meta === "object" &&
    obj.meta !== null
  );
}

/**
 * Subscribe to FastAPI `/ws/live` (bridging MongoDB Change Streams & simulator telemetry).
 * Debounces bursts for full data refreshes while optionally firing `onTelemetry` immediately
 * so visual gauges (e.g. WashingMachineVisual) respond frame-by-frame.
 */
export function useLiveUpdates(
  onEvent: () => void,
  eventTypes: ReadonlyArray<string> = ["change_stream", "telemetry"],
  onTelemetry?: (record: TelemetryRecordOut) => void
): LiveSocketStatus {
  const [status, setStatus] = useState<LiveSocketStatus>("connecting");
  const callbackRef = useRef<() => void>(onEvent);
  const eventTypesRef = useRef<ReadonlyArray<string>>(eventTypes);
  const telemetryCallbackRef = useRef<((record: TelemetryRecordOut) => void) | undefined>(
    onTelemetry
  );

  useEffect(() => {
    callbackRef.current = onEvent;
  }, [onEvent]);

  useEffect(() => {
    eventTypesRef.current = eventTypes;
  }, [eventTypes]);

  useEffect(() => {
    telemetryCallbackRef.current = onTelemetry;
  }, [onTelemetry]);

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
        if (!envelope?.type) {
          return;
        }

        if (
          envelope.type === "telemetry" &&
          telemetryCallbackRef.current &&
          isTelemetryRecord(envelope.data)
        ) {
          telemetryCallbackRef.current(envelope.data);
        }

        if (!eventTypesRef.current.includes(envelope.type)) {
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

import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { otelIntegration } from "eve/instrumentation/otel";

// Any OTLP/HTTP-compatible collector works. The exporter reads the standard
// OTEL_EXPORTER_OTLP_* variables, including endpoint and optional headers.
// Without an endpoint this destination stays empty, so nothing is exported and
// the exporter never retries against its localhost default.
const hasCollector = Boolean(
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT || process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT,
);

export default otelIntegration(hasCollector ? { traceExporter: new OTLPTraceExporter() } : {});

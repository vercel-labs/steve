import { otel } from "eve/instrumentation/otel";

// Process-wide trace policy. Traces are always emitted, but prompt and output
// bodies stay out of every destination unless the operator opts in after
// reviewing the collector, its access policy, and its retention.
export default otel({
  tracePolicy: () => ({
    emit: true,
    recordInputs: process.env.OTEL_RECORD_INPUTS === "true",
    recordOutputs: process.env.OTEL_RECORD_OUTPUTS === "true",
  }),
});

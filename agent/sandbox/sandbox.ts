import { defineSandbox } from "eve/sandbox";
import { DockerSandbox } from "eve/sandbox/docker";
import { MOVIES_CSV } from "./movies";

// Code isolation without Vercel Sandbox.
//
// Model-authored Python runs inside a Docker container, never in the host Node
// process. Pin the multi-architecture image digest so every host gets the same
// Python and Bash environment. The digest is the image this Eve release pins as
// its default (`ghcr.io/vercel/eve:dockerfile-a22b7f0d63c2`); move it together
// with Eve upgrades.
export const environment = DockerSandbox.image(
  "ghcr.io/vercel/eve@sha256:f479d9138635a6c4d377de6c6178dd646c59e146872f1824194478b8cd0c362e",
  { pullPolicy: "if-not-present" },
);

// The Docker provider supports only "allow-all" / "deny-all" network policy
// (no domain allow-lists). We lock egress to "deny-all": this analysis agent
// only needs local compute, and deny-all strengthens the isolation proof (the
// container cannot phone home or reach host services).
//
// Seed a small, recognizable movie database into the sandbox when a durable
// session first opens it, so the agent has data to analyze immediately (no need
// to ask the user to upload anything). The agent reads /workspace/movies.csv.
// Eve can run this selector more than once against the same sandbox before it
// records it, so the seed write must stay safe to repeat.
export default defineSandbox(async () => {
  const sandbox = await environment.open({ networkPolicy: "deny-all" });
  await sandbox.writeTextFile({
    path: "movies.csv",
    content: MOVIES_CSV,
  });
  return sandbox;
});

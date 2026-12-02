import assert from "node:assert/strict";
import { Client } from "eve/client";

const host = (process.env.SELF_HOST_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
const username = process.env.ROUTE_AUTH_BASIC_USER?.trim();
const password = process.env.ROUTE_AUTH_BASIC_PASSWORD;
const target = new URL(host);
const isLoopback = ["localhost", "127.0.0.1", "::1"].includes(target.hostname);

assert.equal(
  Boolean(username),
  Boolean(password),
  "Set both ROUTE_AUTH_BASIC_USER and ROUTE_AUTH_BASIC_PASSWORD, or neither for localhost.",
);

const auth = username && password ? { basic: { username, password } } : undefined;
assert.ok(
  !auth || target.protocol === "https:" || isLoopback,
  "Refusing to send Basic credentials over non-loopback HTTP.",
);
const headers = target.protocol === "http:" && isLoopback ? { "x-forwarded-proto": "https" } : undefined;

if (process.env.SELF_HOST_EXPECT_AUTH === "1") {
  const response = await fetch(`${host}/eve/v1/info`, { headers, redirect: "manual" });
  assert.equal(response.status, 401, "Unauthenticated production access must return 401.");
}

const client = new Client({
  baseUrl: host,
  auth,
  headers,
  redirect: "error",
});
const health = await client.health();
assert.equal(health.status, "ready");

const info = await client.info();
assert.equal(info.agent.name, "steve");

const { session, delivery: firstDelivery } = await client.sessions.create({
  message: "What year was Inception, and who directed it? Use run_python and cite the dataset result.",
});
const first = await readDelivery(firstDelivery);

assert.equal(first.result.status, "completed", "The movie lookup turn did not complete.");
const firstToolOutput = completedToolOutput(first.events, "run_python");
assert.equal(firstToolOutput.exitCode, 0);
assert.match(firstToolOutput.stdout, /2010/);
assert.match(firstToolOutput.stdout, /Christopher Nolan/i);
assert.match(first.result.reply ?? "", /2010/);
assert.match(first.result.reply ?? "", /Christopher Nolan/i);

const second = await readDelivery(
  await session.send("What rating does that same dataset give it? Use run_python again."),
);

assert.equal(second.result.status, "completed", "The follow-up turn did not complete.");
assert.equal(
  second.result.sessionId,
  first.result.sessionId,
  "The follow-up started a new durable session.",
);
const secondToolOutput = completedToolOutput(second.events, "run_python");
assert.equal(secondToolOutput.exitCode, 0);
assert.match(secondToolOutput.stdout, /8\.8/);
assert.match(second.result.reply ?? "", /8\.8/);

const cancellationVerified =
  process.env.SELF_HOST_SKIP_CANCELLATION === "1" ? false : await verifyCancellation(client);
const outputLimitVerified =
  process.env.SELF_HOST_SKIP_OUTPUT_LIMIT === "1" ? false : await verifyOutputLimit(client);

console.log(
  JSON.stringify(
    {
      agent: info.agent.name,
      health: health.status,
      model: info.agent.model.id,
      sessionId: first.result.sessionId,
      turns: 2 + Number(cancellationVerified) + Number(outputLimitVerified),
      cancellationVerified,
      outputLimitVerified,
    },
    null,
    2,
  ),
);

// A delivery result carries no event log, so capture the delivery's own stream
// alongside its settled summary.
async function readDelivery(delivery, onEvent, options) {
  const events = [];
  for await (const event of delivery.stream(options)) {
    events.push(event);
    await onEvent?.(event);
  }
  return { events, result: await delivery.result(options) };
}

// Stream format v27: `call.requested` names the tool, `call.settled` carries
// the outcome and output of the same call ID.
function completedToolOutput(events, toolName) {
  const callIds = new Set();
  for (const event of events) {
    if (event.type === "call.requested" && event.data.capability.name === toolName) {
      callIds.add(event.data.callId);
    }
  }
  for (const event of events) {
    if (
      event.type === "call.settled" &&
      callIds.has(event.data.callId) &&
      event.data.outcome === "completed"
    ) {
      assert.notEqual(
        event.data.output,
        undefined,
        `${toolName} completed, but its output was not inlined in the stream.`,
      );
      return event.data.output;
    }
  }
  throw new Error(`${toolName} did not settle with a completed call.`);
}

async function verifyCancellation(eveClient) {
  const startedAt = Date.now();
  const signal = AbortSignal.timeout(90_000);
  const { session: cancelled, delivery } = await eveClient.sessions.create({
    message: "Use run_python to execute `import time; time.sleep(60); print('finished')` now.",
    signal,
  });
  let cancellation;

  const { events, result } = await readDelivery(
    delivery,
    async (event) => {
      if (
        !cancellation &&
        event.type === "call.requested" &&
        event.data.capability.name === "run_python"
      ) {
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        // Target the observed turn so a late cancel cannot stop unrelated work.
        cancellation = await cancelled.cancel({ signal, turnId: event.scope?.turnId });
      }
    },
    { signal },
  );

  assert.ok(cancellation, "The Python turn never requested run_python, so nothing was cancelled.");
  assert.ok(
    events.some((event) => event.type === "turn.settled" && event.data.outcome === "cancelled"),
    "The active Python turn did not settle as cancelled.",
  );
  assert.equal(result.status, "cancelled");
  assert.equal(result.sessionEnded, false, "Cancellation ended the durable session.");
  assert.ok(Date.now() - startedAt < 30_000, "Cancellation waited for the 60-second process.");
  return true;
}

async function verifyOutputLimit(eveClient) {
  const { delivery } = await eveClient.sessions.create({
    message:
      "Deployment verification: use run_python to execute `print('x' * 300000)` and report the tool's exit code.",
  });
  const { events } = await readDelivery(delivery);
  const output = completedToolOutput(events, "run_python");

  assert.equal(output.exitCode, 125);
  assert.match(output.stderr, /output exceeded 262144 bytes/i);
  return true;
}

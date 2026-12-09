import { type EveAuthFn, eveChannel } from "eve/channels/eve";
import { httpBasic, localDev, placeholderAuth } from "eve/channels/auth";

const username = process.env.ROUTE_AUTH_BASIC_USER?.trim();
const password = process.env.ROUTE_AUTH_BASIC_PASSWORD;

// Local loopback requests remain frictionless. Every non-loopback request must
// authenticate, and a missing production credential fails closed with a 401.
const configuredAuth =
  username && password ? httpBasic({ username, password }) : placeholderAuth();
const productionAuth: EveAuthFn = async (request) => {
  const forwardedProtocol = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  if (new URL(request.url).protocol !== "https:" && forwardedProtocol !== "https") {
    return null;
  }
  const caller = await configuredAuth(request);
  if (!caller) return null;
  // Eve serves GET /eve/v1/info only to operator principals, and httpBasic()
  // authenticates as a user. This deployment has exactly one shared Basic
  // credential and it belongs to the operator, so grant it agent info: the web
  // UI, the deployment health gate, and the smoke client all validate
  // credentials against that route. Revisit this if end users ever get their
  // own credentials, because the payload includes the authored instructions.
  return { ...caller, allowAgentInfo: true };
};

export default eveChannel({
  auth:
    process.env.NODE_ENV === "production" ? [productionAuth] : [localDev(), productionAuth],
  uploadPolicy: "disabled",
});

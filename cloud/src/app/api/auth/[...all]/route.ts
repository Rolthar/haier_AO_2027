import { toNextJsHandler } from "better-auth/next-js";
import { getAuth } from "@/lib/admin/auth.ts";
import { adminAuthConfigured } from "@/lib/config.ts";
import { getAppContext } from "@/lib/context.ts";

export const dynamic = "force-dynamic";

/** Better Auth's endpoints (sign-in, two-factor, sign-out). Sign-up is turned off. */
function handler(method: "GET" | "POST") {
  return (request: Request) => {
    if (!adminAuthConfigured(getAppContext().config)) {
      return new Response("Admin login is not configured", { status: 404 });
    }
    return toNextJsHandler(getAuth())[method](request);
  };
}

export const GET = handler("GET");
export const POST = handler("POST");

import { type AppContext, getAppContext } from "./context.ts";
import { type AuthedDevice, authenticateDevice, type DeviceScope } from "./devices.ts";
import { errorResponse } from "./http.ts";

/** Wraps a device API handler: bearer token and scope check, and `ApiError` responses. */
export async function withDevice(
  request: Request,
  scope: DeviceScope,
  handler: (ctx: AppContext, device: AuthedDevice) => Promise<Response>,
): Promise<Response> {
  try {
    const ctx = getAppContext();
    const device = await authenticateDevice(ctx.sql, request.headers.get("authorization"), scope);
    return await handler(ctx, device);
  } catch (error) {
    return errorResponse(error);
  }
}

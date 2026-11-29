export {
  type ConsentConfig,
  DEFAULT_TIMERS,
  type KioskBaseConfig,
  type KioskConfig,
  type KioskTimers,
  kioskConfigFromParams,
  readKioskConfigFromLocation,
  type StaffCorner,
  validateKioskConfig,
} from "./config.ts";
export { KioskSetupNeeded } from "./KioskSetupNeeded.tsx";
export { TennisKiosk, type TennisKioskProps } from "./TennisKiosk.tsx";

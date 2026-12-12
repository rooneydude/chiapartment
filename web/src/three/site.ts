/**
 * Where the tracked tower stands. The logic lives in shared/ (pure data, no
 * three.js), so that it can be tested without a browser.
 */
export {
  configuredHeight,
  resolveSite,
  towerOutline,
  type Site,
  type TowerBase,
  type TowerOutline,
  type TrackedTower,
} from "../../../shared/src/site";

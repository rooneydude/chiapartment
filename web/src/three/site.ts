/**
 * Where the tracked tower stands. The logic lives in shared/ (pure data, no
 * three.js) so that the unit-map generator places apartments on the same
 * outline the scene draws, and so it can be tested without a browser.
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

import { tasks as previous } from "./comparison.mjs";
import { tasks as holdout } from "./swarm-holdout.mjs";
export { normalize, rpc } from "./acceptance.mjs";
export const tasks = [...previous, ...holdout];

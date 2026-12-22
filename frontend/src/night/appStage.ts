/* The stage of this app: what components talk to. */
import { loadLevels } from "./levels"
import { playerPosition } from "./playerClock"
import { Stage } from "./stage"

export const stage = new Stage({ position: playerPosition, loadLevels })

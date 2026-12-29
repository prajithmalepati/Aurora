/* The stage of this app: what components talk to. */
import { followLevels } from "./followLevels"
import { playerPosition } from "./playerClock"
import { Stage } from "./stage"

export const stage = new Stage({ position: playerPosition, followLevels })

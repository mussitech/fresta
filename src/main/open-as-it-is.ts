import { constants } from 'node:fs'

/** To read what is at a path itself: a link there is not followed, and a pipe does not make this
 * wait. Windows has neither flag. */
export const AS_IT_IS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK

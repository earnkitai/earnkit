/** Anything a mail header could read as a name, a comment or a second address; also spaces and control or invisible characters. */
const NOT_BARE = /[\s\p{C}<>,;:"'`()[\]{}\\\u2018-\u201F]/u

/** One plain address ("ana@example.com") and nothing else. Checked where one is typed, and again right before sending to it. */
export const bareEmail = (s: string): boolean => s.length <= 254 && !NOT_BARE.test(s) && /^[^@]+@[^@]+\.[^@]{2,}$/.test(s)

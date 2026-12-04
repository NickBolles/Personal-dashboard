/** Open the Sessions sheet from anywhere (the phone bar's Sessions, the sidebar, Jump to). */
export const OPEN_SESSIONS_EVENT = "jarvis:sessions";
export const openSessions = () => window.dispatchEvent(new Event(OPEN_SESSIONS_EVENT));

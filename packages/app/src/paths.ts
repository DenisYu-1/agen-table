/** Asks for a file or a folder of this machine's and answers its absolute path, or nothing if the user gave up. */
export type PickPath = () => Promise<string | undefined>;

/** What a Project is called: its folder's name. */
export const projectName = (path: string) => path.split(/[/\\]/).filter(Boolean).at(-1) ?? path;

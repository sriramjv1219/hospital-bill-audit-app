/*
 * The `docker build` and `docker run` arguments of an accuracy run (security-design.md section 1;
 * infrastructure-specification "Infrastructure as code"). One module, reused by the container test,
 * so a real run and the test cannot drift apart. The container has no network, a read-only root,
 * the read-only mounts `/test-set` and `/snapshot.json`, the writable run folder at `/out` and an
 * in-memory `/reader-tmp`. The only values passed in are the run ID, the commit, the clean flag and,
 * when set, the number of reader processes; no secret is ever passed (NFR7.8).
 */

/** The image tag of a commit. */
export const imageTag = (commit: string) => `accuracy-runner:${commit}`;

/** The Dockerfile, relative to the repository root. */
export const DOCKERFILE = "accuracy-runner/Dockerfile";

/** `docker build` arguments: the commit as `CODE_COMMIT`, tagged `accuracy-runner:<commit>`. */
export function buildArgs(repoRoot: string, commit: string): string[] {
  return [
    "build",
    "-f",
    `${repoRoot}/${DOCKERFILE}`,
    "--build-arg",
    `CODE_COMMIT=${commit}`,
    "-t",
    imageTag(commit),
    repoRoot,
  ];
}

/** The host folders and image of one run, turned into `docker run` isolation arguments (NFR7.8; security-design.md section 1). */
export interface RunArgsInput {
  readonly testSet: string;
  readonly snapshot: string;
  readonly runDir: string;
  readonly runId: string;
  readonly commit: string;
  readonly clean: boolean;
  readonly readers?: number;
}

/** The isolation settings, in order: the list the container test checks (section 1). */
export function isolationArgs(
  input: Pick<RunArgsInput, "testSet" | "snapshot" | "runDir" | "runId">,
): string[] {
  return [
    "--rm",
    "--network",
    "none",
    "--read-only",
    "--label",
    `accuracy-run=${input.runId}`,
    "--mount",
    `type=bind,src=${input.testSet},dst=/test-set,readonly`,
    "--mount",
    `type=bind,src=${input.snapshot},dst=/snapshot.json,readonly`,
    "--mount",
    `type=bind,src=${input.runDir},dst=/out`,
    "--tmpfs",
    "/reader-tmp",
  ];
}

/** `docker run` arguments: the isolation settings, the image, then the run-time values. */
export function runArgs(input: RunArgsInput): string[] {
  return [
    "run",
    ...isolationArgs(input),
    imageTag(input.commit),
    "--run-id",
    input.runId,
    "--commit",
    input.commit,
    "--clean",
    String(input.clean),
    ...(input.readers !== undefined ? ["--readers", String(input.readers)] : []),
  ];
}

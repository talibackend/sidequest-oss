import { startDaemon, type DaemonHandle } from "../../src/daemon/server.js";
import { createTempWorkspace, type TempWorkspace } from "./temp-fs.js";
import { FakeOpenVisio } from "./fake-openvisio.js";

export interface TestDaemon {
  daemon: DaemonHandle;
  temp: TempWorkspace;
  intelligence: FakeOpenVisio;
  cleanup(): Promise<void>;
}

export async function startTestDaemon(
  options: { probeOnStart?: boolean } = {},
): Promise<TestDaemon> {
  const temp = await createTempWorkspace();
  const intelligence = new FakeOpenVisio();
  const daemon = await startDaemon({
    home: temp.home,
    workspace: temp.workspace,
    intelligence,
    probeOnStart: options.probeOnStart ?? false,
  });
  return {
    daemon,
    temp,
    intelligence,
    async cleanup(): Promise<void> {
      await daemon.close();
      await temp.cleanup();
    },
  };
}

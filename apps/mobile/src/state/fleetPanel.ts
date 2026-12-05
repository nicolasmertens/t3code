import { type BringResearchInput, type PrepareDiscussEmailsInput } from "@t3tools/contracts";
import { executeConnectedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";
import { createEnvironmentCommand } from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";

const DISCUSS_EMAILS_TIMEOUT_MS = 25_000;
const BRING_RESEARCH_TIMEOUT_MS = 25_000;

export const fleetPanelEnvironment = {
  prepareDiscussEmails: createEnvironmentCommand(connectionAtomRuntime, {
    label: "fleet-panel:prepare-discuss-emails",
    execute: (input: PrepareDiscussEmailsInput) =>
      executeConnectedEnvironmentHttpRequest({
        group: "fleetPanel",
        method: "POST",
        url: (urls) => urls.prepareDiscussEmails(),
        timeoutMs: DISCUSS_EMAILS_TIMEOUT_MS,
        request: ({ client, headers }) => client.prepareDiscussEmails({ headers, payload: input }),
      }),
  }),
  bringResearch: createEnvironmentCommand(connectionAtomRuntime, {
    label: "fleet-panel:bring-research",
    execute: (input: BringResearchInput) =>
      executeConnectedEnvironmentHttpRequest({
        group: "fleetPanel",
        method: "POST",
        url: (urls) => urls.bringResearch(),
        timeoutMs: BRING_RESEARCH_TIMEOUT_MS,
        request: ({ client, headers }) => client.bringResearch({ headers, payload: input }),
      }),
  }),
};

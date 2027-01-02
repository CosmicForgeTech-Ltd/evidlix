import api, { route } from '@forge/api';
import Resolver from '@forge/resolver';
import type { InvocationContext } from './privacy/identity';
import { createService } from './service';
import { forgeStore } from './storage/store';

const service = createService({
  store: forgeStore,
  async isJiraAdmin() {
    const response = await api
      .asUser()
      .requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`);
    if (!response.ok) return false;
    const body = (await response.json()) as {
      permissions?: { ADMINISTER?: { havePermission?: boolean } };
    };
    return body.permissions?.ADMINISTER?.havePermission === true;
  },
  // Lets testers exercise plan states; ignored in production by the resolver.
  licenseOverride: () => process.env.LICENSE_OVERRIDE,
  // Stops exports and downloads without a code change; applies at the next deployment.
  exportsPaused: () => process.env.EVIDLIX_PAUSE_EXPORTS === 'true',
  now: () => new Date(),
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log: (entry) => console.log(JSON.stringify(entry)),
});

const resolver = new Resolver();
for (const action of service.actions) {
  resolver.define(action, ({ payload, context }) =>
    service.invoke(action, payload, context as InvocationContext),
  );
}

export const handler = resolver.getDefinitions();

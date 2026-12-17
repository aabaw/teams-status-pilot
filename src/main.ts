import { getPilotStore } from './storage/store';

const APP_TAG = '[Teams Status Pilot]';

function bootstrap(): void {
  const host = window.location.hostname;
  const store = getPilotStore();
  const { mode, fixedStatus } = store.getState();
  console.info(`${APP_TAG} Initialized on ${host} (mode: ${mode}, fixed: ${fixedStatus})`);
}

bootstrap();

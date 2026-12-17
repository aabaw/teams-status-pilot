import { installInterceptors } from './api/interceptor';
import { notifyHttpAuthFailure, startSessionGuard } from './api/sessionGuard';
import { parseWorkHoursPayload } from './api/workHoursSync';
import { PilotEngine } from './engine/stateMachine';
import { getPilotStore } from './storage/store';

const APP_TAG = '[Teams Status Pilot]';

function bootstrap(): void {
  const host = window.location.hostname;
  const store = getPilotStore();

  startSessionGuard();

  if (host === 'login.microsoftonline.com') {
    console.info(`${APP_TAG} Session guard active on Entra sign-in host`);
    return;
  }

  const engine = new PilotEngine(store);

  installInterceptors({
    shouldForceActiveReport: () => engine.shouldForceActiveReport(),
    onPresenceToken: () => {
      engine.notifyTokenCaptured();
    },
    onCallActivityChange: (inCall) => {
      engine.notifyCallActivity(inCall);
    },
    onScreenShareChange: (sharing) => {
      engine.notifyScreenSharing(sharing);
    },
    onAuthFailure: (url, status) => {
      notifyHttpAuthFailure(url, status);
    },
    onWorkHoursPayload: (url, payload) => {
      const parsed = parseWorkHoursPayload(payload, url);
      if (parsed) {
        store.saveSyncedWorkHours(parsed);
      }
    },
  });

  engine.start();

  const { mode, fixedStatus } = store.getState();
  console.info(`${APP_TAG} Engine active on ${host} (mode: ${mode}, fixed: ${fixedStatus})`);
}

bootstrap();

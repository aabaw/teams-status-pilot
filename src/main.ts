import { installInterceptors, tryCaptureTokenFromBrowserStorage } from './api/interceptor';
import {
  notifyHttpAuthFailure,
  notifyHttpAuthSuccess,
  notifyRealCallStateChange,
  startSessionGuard,
} from './api/sessionGuard';
import { parseWorkHoursPayload } from './api/workHoursSync';
import { PilotEngine } from './engine/stateMachine';
import { getPilotStore } from './storage/store';
import { PilotWidget } from './ui/App';

const APP_TAG = '[Teams Status Pilot]';

function bootstrap(): void {
  const host = window.location.hostname;
  const store = getPilotStore();

  startSessionGuard();

  if (host === 'login.microsoftonline.com') {
    console.info(`${APP_TAG} Session guard active on Entra sign-in host`);
    return;
  }

  const engine = new PilotEngine(store, {
    hasPresenceToken: () => tryCaptureTokenFromBrowserStorage() !== null,
  });
  const widget = new PilotWidget(store, engine);

  installInterceptors({
    shouldForceActiveReport: () => engine.shouldForceActiveReport(),
    onPresenceToken: () => {
      engine.notifyTokenCaptured();
    },
    onCallActivityChange: (inCall) => {
      engine.notifyCallActivity(inCall);
    },
    onRealCallChange: (inRealCall) => {
      notifyRealCallStateChange(inRealCall);
    },
    onOwnPresenceObserved: (availability) => {
      engine.notifyObservedOwnPresence(availability);
    },
    onScreenShareChange: (sharing) => {
      engine.notifyScreenSharing(sharing);
    },
    onAuthFailure: (url, status) => {
      notifyHttpAuthFailure(url, status);
    },
    onAuthSuccess: (url) => {
      notifyHttpAuthSuccess(url);
    },
    onCalendarEvents: (_url, payload) => {
      engine.notifyCalendarPayload(payload);
    },
    onWorkHoursPayload: (url, payload) => {
      const parsed = parseWorkHoursPayload(payload, url);
      if (parsed) {
        store.saveSyncedWorkHours(parsed);
      }
    },
  });

  engine.start();
  widget.mount();

  const { mode, fixedStatus } = store.getState();
  console.info(`${APP_TAG} Ready on ${host} (mode: ${mode}, fixed: ${fixedStatus})`);
}

bootstrap();

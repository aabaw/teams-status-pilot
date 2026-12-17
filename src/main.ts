const APP_TAG = '[Teams Status Pilot]';

function bootstrap(): void {
  const host = window.location.hostname;
  console.info(`${APP_TAG} Initialized on ${host}`);
}

bootstrap();

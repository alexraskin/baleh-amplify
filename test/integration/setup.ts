// mise sets AWS_PROFILE for the CLI; tests must never reach the real account, so the SDK
// gets the fake keys from vitest.config.ts instead.
delete process.env.AWS_PROFILE;
delete process.env.AWS_SESSION_TOKEN;

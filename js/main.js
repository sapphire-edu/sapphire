// Boot: initial render, then wire up every feature's event listeners.

normalizeStoredUiVersion();
setTheme(state.theme.mode, state.theme.variant);
initTabs();
renderElectiveGrid();
updateGreeting();
maybeStartOnboarding();
render();
updateGraphSmoothnessUI();
renderOnboardingSmoothingPreview();
initProfile();
initFriends();
initCloud();
initScheduleImport();
initNotifications();

bindUiEvents();
bindSyncEvents();
bindThemeEvents();
bindOnboardingEvents();
bindWrappedEvents();
bindAchievements();
bindSubjectsEvents();
bindStorageEvents();
bindAnalyticsEvents();
bindCalendarEvents();
bindTimetableEvents();
bindLeaderboardEvents();
bindChartsEvents();
bindSchoolYear();
bindYearSetup();
bindGradebookYear();
bindPhone();

if (sapphireApi && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('./offline-worker.js').catch(() => {});
}

// Boot: initial render, then wire up every feature's event listeners.

normalizeStoredUiVersion();
setTheme(state.theme.mode, state.theme.variant);
initTabs();
renderElectiveGrid();
renderExportSubjectFilters();
updateExportFilterAvailability();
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
bindShareEvents();
bindWrappedEvents();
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

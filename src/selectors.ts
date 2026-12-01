/**
 * Every selector and text matcher the bot uses. Each entry lists fallbacks tried in order; entries
 * under captions.dom run inside the page, so they must be plain CSS. *Text entries are regexes.
 */

/** Added to the meeting link to skip the app launcher; JOIN_EXPERIENCE adds lightExperience. */
export const launcherQueryParams: Record<string, string> = {
  msLaunch: 'false',
  type: 'meetup-join',
  directDl: 'true',
  enableMobilePage: 'true',
  suppressPrompt: 'true',
};

export const selectors = {
  launcher: {
    continueInBrowser: [
      '[data-tid="joinOnWeb"]',
      'button:has-text("Continue on this browser")',
      'a:has-text("Continue on this browser")',
      'button:has-text("Join on the web instead")',
      'a:has-text("Join on the web instead")',
    ],
    text: [/continue on this browser/i, /join on the web instead/i, /open (in )?(the )?teams app/i],
  },

  /** Dialogs that can appear before or on the pre-join screen. Clicked if visible. */
  dismissDialogs: [
    'button:has-text("Continue without audio or video")',
    'button:has-text("Dismiss")',
  ],

  prejoin: {
    nameInput: [
      'input[data-tid="prejoin-display-name-input"]',
      'input[placeholder="Type your name"]',
      'input[placeholder*="name" i]',
    ],
    joinButton: [
      'button[data-tid="prejoin-join-button"]',
      'button:has-text("Join now")',
      'button:has-text("Join meeting")',
    ],
    cameraToggle: [
      '[data-tid="toggle-video"]',
      '[role="switch"][title*="camera" i]',
      '[role="switch"][aria-label*="camera" i]',
      'input[type="checkbox"][aria-label*="camera" i]',
    ],
    micToggle: [
      '[data-tid="toggle-mute"]',
      '[role="switch"][title*="mic" i]',
      '[role="switch"][aria-label*="mic" i]',
      'input[type="checkbox"][aria-label*="mic" i]',
    ],
  },

  /** Shown on the pre-join screen after clicking Join. */
  connecting: {
    text: [/^\s*Connecting\s*(\.\.\.|…)?\s*$/im],
  },

  lobby: {
    text: [
      /someone (in the meeting )?(should|will) let you in/i,
      /when the meeting starts, we'll let people know you're waiting/i,
      /waiting for (someone|the organizer) to let you in/i,
      /we've let people in the meeting know you're waiting/i,
    ],
  },

  inMeeting: {
    /** Any of these visible means we are in the call. */
    markers: [
      '#hangup-button',
      'button[data-tid="hangup-main-btn"]',
      'button[data-tid="call-hangup"]',
      'button[aria-label="Leave"]',
      'button[aria-label^="Leave" i]',
    ],
    /** Participant count on the People button, the bot included. */
    participantCount: ['#roster-button [data-tid="roster-button-tile"]', '[data-tid="roster-button-tile"]'],
    /** The People button; it has no count badge when the bot is alone. */
    peopleButton: ['#roster-button', 'button[aria-label="People"]'],
    leaveButton: [
      '#hangup-button',
      'button[data-tid="hangup-main-btn"]',
      'button[data-tid="call-hangup"]',
      'button[aria-label="Leave"]',
      'button[aria-label^="Leave" i]',
    ],
  },

  captionsMenu: {
    /** A direct toolbar button, if the UI has one. */
    directToggle: ['#closed-captions-button', 'button[aria-label*="live captions" i]'],
    moreButton: [
      '#callingButtons-showMoreBtn',
      'button[data-tid="more-button"]',
      'button[aria-label="More"]',
      'button[aria-label^="More actions" i]',
      'button:has-text("More")',
    ],
    languageAndSpeech: [
      '[role="menuitem"][aria-label*="Language and speech" i]',
      '[role="menuitem"]:has-text("Language and speech")',
      '#LanguageSpeechMenuControl-id',
    ],
    turnOnCaptions: [
      '#closed-captions-button',
      '[role="menuitem"]:has-text("Show live captions")',
      '[role="menuitem"]:has-text("Turn on live captions")',
      '[role="menuitemcheckbox"]:has-text("live captions")',
      '[role="menuitem"]:has-text("live captions")',
    ],
    /** Caption settings gear > Meeting spoken language > a row per language code. */
    captionSettingsButton: [
      'button[data-tid="closed-captions-settings-menu-trigger-button"]',
      'button[aria-label="Live Caption, Caption Settings"]',
      'button[aria-label*="caption settings" i]',
    ],
    spokenLanguageMenuItem: [
      '[data-tid="captions-settings-redesign-spoken-language"]',
      '[role="menuitem"]:has-text("Meeting spoken language")',
    ],
    /** `%CODE%` -> SPOKEN_LANGUAGE_CODE (e.g. en-gb), `%LANG%` -> SPOKEN_LANGUAGE label. */
    spokenLanguageOption: [
      '[role="menuitemradio"][data-tid="captions-settings-redesign-spoken-language-%CODE%"]',
      '[role="menuitemradio"]:has-text("%LANG%")',
    ],
    confirmButton: ['button:has-text("Update")', 'button:has-text("Confirm")', 'button:has-text("Change")'],
    /** The video gallery (data-tid="only-videos-wrapper") also has role=menu; exclude it. */
    openMenu: ['[role="menu"]:not([data-tid="only-videos-wrapper"])'],
  },

  chat: {
    openButton: ['#chat-button', 'button[data-tid="chat-button"]', 'button[aria-label="Chat"]', 'button[aria-label^="Chat" i]'],
    compose: [
      '[data-tid="ckeditor"][contenteditable="true"]',
      '[data-tid="ckeditor"] [contenteditable="true"]',
      'div[contenteditable="true"][role="textbox"]',
      'div[contenteditable="true"][aria-label*="message" i]',
      'textarea[placeholder*="message" i]',
    ],
    sendButton: [
      'button[data-tid="newMessageCommands-send"]',
      'button[aria-label="Send"]',
      'button[aria-label^="Send" i]',
      'button[title^="Send" i]',
    ],
    /** Text that means guests can't chat in this meeting. */
    disabledText: [/chat (is|has been) (disabled|turned off)/i, /you can't (send messages|chat)/i, /only .* can chat/i],
  },

  captions: {
    /** Plain CSS only: these run inside the page. */
    dom: {
      // The list is virtualised: off-screen lines leave the DOM, and Teams rewrites text in place.
      placeholder: ['[data-tid="closed-caption-default-text"]'],
      list: ['[data-tid="closed-caption-v2-virtual-list-content"]'],
      container: [
        '[data-tid="closed-caption-renderer-wrapper"]',
        '[data-tid="closed-captions-renderer"]',
        '[data-tid="closed-caption-v2-window-wrapper"]',
      ],
      /** One element per caption line. */
      text: ['[data-tid="closed-caption-text"]'],
      /** Speaker name; looked up in the nearest ancestor of a text element that contains one. */
      speaker: ['[data-tid="author"]', '.ui-chat__message__author'],
    },
    /** Attributes listed by --snapshot-only discovery. */
    discoveryPattern: /caption|subtitle|transcript/i,
  },

  endStates: {
    deniedText: [
      /denied your request to join/i,
      /you(?:'ve| have)? been denied/i,
      /sorry, but you were denied access/i,
      /your request to join (was|has been) declined/i,
    ],
    removedText: [/you(?:'ve| have)? been removed from (this|the) meeting/i, /someone removed you/i],
    endedText: [/the meeting has ended/i, /this meeting has ended/i, /the call has ended/i, /meeting ended/i],
    leftText: [/you left the meeting/i, /how was the (call|meeting) quality/i, /rejoin/i],
    blockedText: [
      /captcha/i,
      /verify (that )?you(?:'re| are) (a )?human/i,
      /are you a robot/i,
      /you can't join this meeting/i,
      /we couldn't (get you into|join) the meeting/i,
      /anonymous users can't join/i,
      /sign in to join this meeting/i,
      /your browser (isn't|is not) supported/i,
    ],
    /** Stop if the guest flow lands on sign-in. */
    signInHosts: ['login.microsoftonline.com', 'login.live.com'],
    errorText: [/something went wrong/i, /we ran into a problem/i],
  },
};

export type SelectorList = string[];

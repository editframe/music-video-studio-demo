import { escape, formatTime, icon, iconButton } from "./view.mjs";

const jobStates = {
  queued: "Queued",
  running: "Generating",
  complete: "Ready",
  failed: "Failed",
  uncertain: "Interrupted",
};

function generationCard(job, state) {
  const asset = job.result?.asset;
  const placement = job.placement;
  const active = state.auditionId === job.id;
  const destination = job.target?.name ?? "Media library";
  const timeline = job.target?.kind === "timeline";
  const preview =
    asset?.kind === "audio"
      ? `<audio src="${escape(asset.src)}" controls preload="none" aria-label="${escape(asset.name)}"></audio>`
      : asset?.kind === "image"
        ? `<img src="${escape(asset.src)}" loading="lazy" alt="${escape(asset.name)}">`
        : asset?.kind === "video"
          ? `<img class="take-poster" data-generation-poster data-asset-id="${escape(asset.id)}" alt="" ${asset.posterSrc ? `src="${escape(asset.posterSrc)}"` : "hidden"}>`
          : "";
  const controls = placement?.current
    ? `<span class="take-current">${timeline ? "On timeline" : "Current take"}</span>`
    : placement?.available
      ? `<div class="control-row">
          ${active ? '<button type="button" class="secondary" data-action="clear-audition">Stop audition</button>' : `<button type="button" class="secondary" data-preview-take="${escape(job.id)}">${icon("play")} Audition</button>`}
          <button type="button" class="primary" data-use-take="${escape(job.id)}">${timeline ? "Add to timeline" : job.kind === "music" ? "Use score" : "Use take"}</button>
        </div>`
      : state.watching && asset && !placement?.message
        ? `<p class="property-origin">Leave Watch Together to audition or place this take.</p>`
        : "";
  return `<article class="generation-card" data-generation-job="${escape(job.id)}">
    <div class="job-top"><strong>${escape(asset?.name ?? job.title)}</strong><span>${jobStates[job.status] ?? "Pending"}</span></div>
    <p>${escape(destination)}${job.format ? " · " + (job.format === "portrait" ? "9:16" : job.format === "landscape" ? "16:9" : "1:1") : ""}${job.durationSeconds ? " · " + Number(job.durationSeconds) + " s" : ""}</p>
    ${job.error ? `<p class="assistant-error">${escape(job.error)}</p>` : ""}
    ${placement?.message ? `<p>${escape(placement.message)}</p>` : ""}
    ${
      asset?.kind === "video" && !placement?.available && !placement?.current
        ? `<video src="${escape(asset.src)}" data-generation-poster data-asset-id="${escape(asset.id)}" ${asset.posterSrc ? `poster="${escape(asset.posterSrc)}"` : ""} controls muted playsinline preload="none" aria-label="${escape(asset.name)}"></video>`
        : preview
    }
    ${controls}
    ${job.canRetry ? `<button type="button" class="secondary" data-retry-generation="${escape(job.id)}">${icon("rotate-ccw")} Retry generation</button>` : ""}
  </article>`;
}

function editSuggestionChip(state) {
  if (state.wholeProject || state.targetKind === "project") {
    return '<button type="button" data-assistant-suggest="Switch to karaoke lyrics and add a waveform">Karaoke + waveform</button><button type="button" data-assistant-suggest="Make it landscape with an amber accent">Landscape + amber</button>';
  }
  if (state.targetKind === "lyric") {
    return '<button type="button" data-assistant-suggest="Move this lyric to the top">Move this lyric up</button>';
  }
  if (state.targetKind === "scene") {
    return '<button type="button" data-assistant-suggest="Use a slow push in on this scene">Slow push in</button>';
  }
  if (state.targetKind === "overlay" && state.targetId === "title") {
    return '<button type="button" data-assistant-suggest="Move the title to the bottom">Move title to bottom</button><button type="button" data-assistant-suggest="Hide the title">Hide title</button>';
  }
  if (state.targetKind === "overlay" && state.targetId === "waveform") {
    return '<button type="button" data-assistant-suggest="Show the waveform">Show waveform</button><button type="button" data-assistant-suggest="Move the waveform to the center">Center waveform</button>';
  }
  return '<button type="button" data-project-suggest="Make it landscape with an amber accent">Whole project · Landscape + amber</button>';
}

export function assistantPanel(state) {
  const modes = [
    ["edit", "Chat"],
    ["artwork", "Artwork"],
    ["video", "Video"],
    ["music", "Score"],
  ];
  const header = `<div class="segmented assistant-modes" role="group" aria-label="Assistant mode">
    ${modes.map(([id, label]) => `<button type="button" data-assistant-mode="${id}" aria-pressed="${state.mode === id}" class="${state.mode === id ? "active" : ""}">${label}</button>`).join("")}
  </div>`;
  const atTimeline = state.mode === "video" && state.targetKind === "timeline";
  const append =
    state.timelineCanAppend && state.timelinePlacement !== "playhead";
  const scopeAction = atTimeline
    ? `<button type="button" class="subtle" data-action="clear-timeline-target">Use selected scene</button>`
    : state.mode !== "music" && state.selectedLabel !== "Whole project"
      ? `<button type="button" class="subtle" data-action="toggle-assistant-scope">${state.wholeProject ? "Use selection" : "Whole project"}</button>`
      : "";
  const scope = `<div class="assistant-target"><span>Target</span><strong title="${escape(state.selectionLabel)}">${escape(state.selectionLabel)}</strong>${scopeAction}</div>`;

  if (state.mode !== "edit") {
    const kind = state.mode;
    const video = kind === "video";
    const score = kind === "music";
    const label = score
      ? "score"
      : atTimeline
        ? "clip"
        : video
          ? "video"
          : "artwork";
    const hint = atTimeline
      ? "Audition the generated clip at this position, then add it to the timeline."
      : score
        ? "Audition a new score against the existing picture before changing the master."
        : state.targetKind === "scene"
          ? "New takes are kept with the target scene. Audition before using one."
          : "New takes go to Media. Select a scene to audition a take in the cut.";
    const available = score
      ? state.musicEnabled
      : video
        ? state.videoEnabled
        : state.artworkEnabled;
    const frames = [
      ["portrait", "9:16 Portrait"],
      ["landscape", "16:9 Landscape"],
      ...(!video ? [["square", "1:1 Square"]] : []),
    ];
    const currentFrame =
      video && state.projectFormat === "square"
        ? "landscape"
        : state.projectFormat;
    const appendCapacitySec =
      Number.isFinite(state.timelineAppendMs) && state.timelineAppendMs > 0
        ? (state.timelineAppendMs / 1000).toFixed(1)
        : null;
    const appendLabel = appendCapacitySec
      ? `After last clip (${appendCapacitySec} s available)`
      : "After last clip";
    const durationValue =
      state.generationOptions?.[kind]?.duration ?? state.suggestedDuration;
    const appendCapNote =
      atTimeline &&
      append &&
      appendCapacitySec &&
      Number(durationValue) * 1000 > state.timelineAppendMs + 50
        ? `<p class="fine">Only ${appendCapacitySec} s of audio remain after the cut; longer takes trim to fit.</p>`
        : "";
    return `${header}${scope}
    <div class="assistant-scroll assistant-generation-scroll">
      ${!available ? `<p class="assistant-hint">Generating ${label} is unavailable on this server.</p>` : ""}
      ${state.jobs.length ? `<div class="generation-list">${state.jobs.map((job) => generationCard(job, state)).join("")}</div>` : ""}
      ${state.pendingSubmissions.map((request) => `<article class="generation-card"><strong>${escape(request.title)}</strong><p role="status">${request.submitting ? "Submitting…" : escape(request.error || "Checking submission")}</p>${request.submitting ? "" : `<button type="button" class="secondary" data-check-generation="${escape(request.requestId)}">Check submission</button>`}</article>`).join("")}
      ${available && !state.jobs.length && !state.pendingSubmissions.length ? `<p class="assistant-hint">${hint}</p>` : ""}
      <form class="assistant-form generation-form" data-assistant-form="${kind}">
        ${atTimeline ? `<label>Placement<select name="placement" data-timeline-placement><option value="append"${append ? " selected" : ""}${state.timelineCanAppend ? "" : " disabled"}>${appendLabel}</option><option value="playhead"${append ? "" : " selected"}>At playhead</option></select></label>` : ""}
        <input name="title" data-generation-option="title" aria-label="Take name" placeholder="Take name (optional)" maxlength="65" value="${escape(state.generationOptions?.[kind]?.title ?? "")}">
        ${
          !score
            ? `<div class="field-grid"><label>Source framing<select name="framing" data-generation-option="framing">${frames.map(([id, text]) => `<option value="${id}" ${id === (state.generationOptions?.[kind]?.framing ?? currentFrame) ? "selected" : ""}>${text}</option>`).join("")}</select></label>
          ${video ? `<label>Duration · seconds<input name="duration" data-generation-option="duration" type="number" min="3" max="15" step="1" value="${escape(durationValue)}" required></label>` : ""}</div>
          ${video && state.projectFormat === "square" ? '<p class="fine">Square previews crop the generated footage.</p>' : ""}
          ${appendCapNote}`
            : ""
        }
        <textarea name="prompt" data-assistant-draft="${kind}" aria-label="${score ? "Score" : video ? "Video" : "Artwork"} prompt" placeholder="${score ? "Describe the mood, tempo, and instruments" : video ? "Describe the action and camera movement" : "Describe the scene and its look"}" maxlength="1200" required>${escape(state.drafts[kind] ?? "")}</textarea>
        <button class="primary" ${!available ? "disabled" : ""}>${icon("sparkles")} Generate ${label}</button>
      </form>
    </div>`;
  }

  const proposal = state.proposal;
  const proposalStale = Boolean(proposal?.stale);
  return `${header}${scope}
    <div class="assistant-scroll">
      ${state.source === "local" ? '<p class="property-origin assistant-mode-note">Command mode active (AI assistant unavailable on this server).</p>' : ""}
      ${
        state.messages.length
          ? state.messages
              .map(
                ({
                  role,
                  text,
                  target,
                }) => `<div class="chat-turn ${role === "user" ? "user-turn" : ""}">
          <span>${role === "user" ? "You" : "Assistant"}${target ? " · " + escape(target) : ""}</span><p>${escape(text)}</p></div>`,
              )
              .join("")
          : `<p class="assistant-hint">Describe an edit, then review the changes before applying them.</p>
        <div class="suggestions">
          ${editSuggestionChip(state)}
        </div>`
      }
      ${
        proposal
          ? `<div class="edit-proposal"><strong>Proposed edits</strong><p>${escape(proposal.targetLabel)}</p>
        <dl class="proposal-changes">${proposal.changes.map(({ label, before, after }) => `<div><dt>${escape(label)}</dt><dd><span>${escape(before)}</span><span aria-hidden="true">→</span><strong>${escape(after)}</strong></dd></div>`).join("")}</dl>
        <div class="control-row">
          ${state.proposalPreview ? '<button type="button" class="secondary" data-action="clear-audition">Stop audition</button>' : `<button type="button" class="secondary" data-action="preview-proposal" ${state.watching || proposalStale ? "disabled" : ""}>Preview changes</button>`}
          <button type="button" class="primary" data-action="apply-assistant" ${proposalStale ? "disabled" : ""}>${icon("check")} Apply edits</button><button type="button" data-action="dismiss-assistant">Dismiss</button>
        </div></div>`
          : ""
      }
      ${state.pending ? '<p class="assistant-hint" role="status">Preparing a suggestion…</p>' : ""}
      ${state.error ? `<p class="assistant-error" role="status">${escape(state.error)}</p>` : ""}
    </div>
    <form class="assistant-form" data-assistant-form="edit">
      <textarea name="message" data-assistant-draft="edit" aria-label="Edit request" placeholder="Ask for a change to the target (Enter to send)" maxlength="1200" required>${escape(state.drafts.edit ?? "")}</textarea>
      <button class="primary icon-btn" aria-label="Send edit request" title="Send edit request" ${state.pending ? "disabled" : ""}>${icon("send")}</button>
    </form>`;
}

export function assetPicker({
  tracks,
  assets,
  search,
  kind,
  destination,
  uploading,
  guest,
}) {
  const matches = (value) => value.toLowerCase().includes(search.toLowerCase());
  const clips =
    kind === "audio"
      ? tracks
          .filter((track) => matches(track.title))
          .map(
            (track) =>
              `<button type="button" class="asset-choice" data-picker-track="${escape(track.id)}">${icon("audio-lines")}<span><strong>${escape(track.title)}</strong><small>${formatTime(track.durationMs, false)}</small></span></button>`,
          )
      : Object.entries(assets)
          .filter(([, asset]) => asset.kind !== "audio" && matches(asset.name))
          .map(
            ([id, asset]) =>
              `<button type="button" class="asset-choice visual-choice" data-picker-asset="${escape(id)}">
          ${asset.kind === "image" || asset.posterSrc ? `<img src="${escape(asset.kind === "image" ? asset.src : asset.posterSrc)}" alt="">` : `<span class="media-glyph" data-video-placeholder>${icon("film")}</span>`}
          <span><strong>${escape(asset.name)}</strong><small>${asset.kind === "image" ? "Artwork" : "Video"}</small></span>
        </button>`,
          );
  const title =
    destination === "master"
      ? "Choose master audio"
      : destination === "append"
        ? "Add a scene"
        : "Choose media";
  return `<div class="dialog-inner media-picker">
    <div class="dialog-head"><h2 id="picker-heading">${title}</h2>${iconButton("close-picker", "x", "Close media picker")}</div>
    <div class="picker-toolbar">
      <div class="segmented" role="group" aria-label="Media type">
        <button type="button" data-picker-kind="visual" class="${kind === "visual" ? "active" : ""}" aria-pressed="${kind === "visual"}">Visuals</button>
        <button type="button" data-picker-kind="audio" class="${kind === "audio" ? "active" : ""}" aria-pressed="${kind === "audio"}">Tracks</button>
      </div>
      <label class="picker-search">${icon("search")}<input placeholder="Search media" aria-label="Search media" data-picker-search value="${escape(search)}"></label>
    </div>
    <div class="picker-grid" id="picker-results">${clips.join("") || '<p class="empty">No matching media.</p>'}</div>
    ${
      guest
        ? ""
        : `<div class="file-drop" data-drop-zone="picker">
      <span>${icon("upload")} ${uploading ? "Importing media…" : "Drop audio, artwork, or video here"}</span>
      <button type="button" class="secondary" data-action="browse-media" ${uploading ? "disabled" : ""}>Browse files</button>
    </div>`
    }
  </div>`;
}

function guestLinkCard(role, label, description, link, disabled, confirmRole) {
  const path = link?.url;
  const active =
    typeof path === "string" && /^\/guest\/[A-Za-z0-9_-]{43}$/.test(path);
  const busy = disabled ? "disabled" : "";
  const confirming = confirmRole === role;
  return `<div class="guest-link-card">
    <div class="guest-link-role"><span>${icon(role === "viewer" ? "eye" : "pencil")}</span><div><strong>${label}</strong><p>${description}</p></div></div>
    ${
      active
        ? `<div class="guest-link-actions">
      <input data-guest-url="${role}" aria-label="${label} guest link" value="${escape(new URL(path, location.origin).href)}" readonly>
      <button type="button" class="secondary" data-copy-guest-link="${role}" aria-label="Copy ${role} link" ${busy}>${icon("copy")} Copy</button>
      ${
        confirming
          ? `<button type="button" class="secondary guest-revoke-confirm" data-revoke-guest-link="${role}" aria-label="Confirm revoking ${role} link" ${busy}>Disconnect</button>
             <button type="button" class="subtle" data-cancel-revoke-guest="${role}" ${busy}>Keep</button>`
          : `<button type="button" class="icon-btn guest-link-revoke" data-prompt-revoke-guest="${role}" aria-label="Revoke ${role} link" title="Revoke ${role} link" ${busy}>${icon("unlink-2")}</button>`
      }
    </div>`
        : `<button type="button" class="secondary guest-create" data-create-guest-link="${role}" aria-label="Create ${role} link" ${busy}>${icon("link")} Create link</button>`
    }
  </div>`;
}

export function sharePanel({
  roomId,
  status,
  people,
  localName,
  defaultName = "",
  clientId,
  inviteUrl,
  pending,
  workspaceTheme,
  guest,
  guestSharing,
  links,
  linksPending,
  linksError,
  confirmRevokeRole,
}) {
  return `<div class="dialog-inner share-panel">
    <div class="dialog-head"><h2 id="share-heading">${guest ? "Room participants" : "Share project"}</h2>${iconButton("close-share", "x", "Close sharing")}</div>
    <label>Your display name
      <div class="name-row">
        <input data-field="room-name" maxlength="30" placeholder="${escape(defaultName || "Enter your name")}" value="${escape(localName)}">
        <button type="button" class="secondary" data-action="save-room-name">Save</button>
      </div>
    </label>
    <label class="workspace-theme">Workspace theme
      <select data-field="workspace-theme"><option value="violet"${workspaceTheme === "violet" ? " selected" : ""}>Violet</option><option value="teal"${workspaceTheme === "teal" ? " selected" : ""}>Teal</option></select>
    </label>
    ${
      roomId
        ? `
      ${
        guest
          ? ""
          : `<label class="team-link-label">${guestSharing ? "Studio team link" : "Editing link"}<input aria-label="Editing link" readonly value="${escape(inviteUrl)}"></label>
      <div class="control-row share-tools">${guest ? "" : `<button type="button" class="primary" data-action="copy-invite">${icon("link")} ${guestSharing ? "Copy team link" : "Copy editing link"}</button>`}
      <button type="button" class="secondary" data-action="leave-room">Leave room</button></div>
      ${
        guestSharing
          ? `<section class="guest-links" aria-label="Guest links" aria-busy="${Boolean(linksPending)}">
        <div class="guest-links-heading"><h3>Guest links</h3><p>Anyone with a link can join without signing in.</p></div>
        ${guestLinkCard("viewer", "Viewer", "Can play and review the shared cut.", links?.viewer, linksPending || !links, confirmRevokeRole)}
        ${guestLinkCard("editor", "Editor", "Can make changes to the shared cut.", links?.editor, linksPending || !links, confirmRevokeRole)}
        ${linksError ? `<p class="assistant-error" role="status">${escape(linksError)}</p><button type="button" class="subtle" data-action="retry-guest-links">Try again</button>` : ""}
      </section>`
          : ""
      }`
      }
      <div class="presence-list"><strong>${status === "connected" ? "In this room" : status === "reconnecting" ? "Reconnecting…" : "Connecting…"}</strong>
      ${people.map((person) => `<span><i class="presence-dot"></i>${escape(person.name)}${person.id === clientId ? " (you)" : ""}</span>`).join("")}</div>
    `
        : `
      <p class="assistant-hint">Create an editing room to share the timeline, media, and lyrics with another browser.</p>
      <div class="dialog-actions"><button type="button" class="primary" data-action="create-room" ${pending ? "disabled" : ""}>${icon("users")} ${pending ? "Creating room…" : "Create editing room"}</button></div>
    `
    }
  </div>`;
}

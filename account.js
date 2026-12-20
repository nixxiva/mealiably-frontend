export const accountRequestTimeout = 90_000;

const authScreens = {
  signIn: { heading: "Sign in to your meal planner", panel: "auth-shortcuts", focus: "email" },
  signUp: { heading: "Create your account", panel: "signup-form", focus: "signup-first-name" },
  checkEmail: { heading: "Check your email", panel: "check-email-view", focus: "check-email-resend" },
  resend: { heading: "Resend confirmation email", panel: "resend-form", focus: "resend-email" },
};

const choiceGroups = {
  dietary_restrictions: "Dietary restrictions",
  preferences: "Food preferences",
  allergies: "Food allergies",
};

function choiceKey(value) {
  return (value || "").toLowerCase().replace(/[,()‐‑-]/g, " ").trim().replace(/\s+/g, " ");
}

// Keep all matching row IDs, even for several spellings of the same choice.
function choiceChanges(choices, field) {
  return choices.flatMap(({ input, records, value }) => {
    if (!input.checked) return records.map(({ id }) => ({ id, _destroy: true }));
    return records.length ? [] : [{ [field]: value }];
  });
}

function collectionChanges(records, field, text) {
  const values = new Map();
  for (const word of text.split(/[,\n]/)) {
    const value = word.trim();
    if (value) values.set(value.toLowerCase(), value);
  }
  const changes = [];
  for (const record of records || []) {
    // An unnamed legacy row cannot be removed by editing visible names.
    if (record[field] == null) continue;
    const name = record[field].toLowerCase();
    if (values.has(name)) values.delete(name);
    else changes.push({ id: record.id, _destroy: true });
  }
  for (const value of values.values()) changes.push({ [field]: value });
  return changes;
}

export function createAccountUI({ request, byId, setMessage, getSession, onNeedsSetup, onReady, onAllergyStatus }) {
  let publicRequest = null;
  let profileTask = null;
  let pendingEmail = "";

  function initialize() {
    byId("auth-extra").innerHTML = `
      <div class="auth-actions" id="auth-shortcuts">
        <button id="show-signup" class="text-button" type="button">Create account</button>
        <button id="show-resend" class="text-button" type="button">Resend confirmation email</button>
      </div>
      <form id="signup-form" hidden>
        <label for="signup-first-name">First name</label>
        <input id="signup-first-name" name="first_name" autocomplete="given-name" required>
        <label for="signup-last-name">Last name</label>
        <input id="signup-last-name" name="last_name" autocomplete="family-name" required>
        <label for="signup-email">Email</label>
        <input id="signup-email" name="email" type="email" autocomplete="email" required>
        <label for="signup-password">Password</label>
        <input id="signup-password" name="password" type="password" autocomplete="new-password" minlength="6" required>
        <label for="signup-password-confirmation">Confirm password</label>
        <input id="signup-password-confirmation" name="password_confirmation" type="password" autocomplete="new-password" minlength="6" required>
        <button id="signup-submit" class="button primary" type="submit">Create account</button>
        <button id="signup-back" class="text-button" type="button">Back to sign in</button>
      </form>
      <div id="check-email-view" hidden>
        <p id="check-email-copy"></p>
        <div class="auth-actions">
          <button id="check-email-resend" class="text-button" type="button">Resend confirmation email</button>
          <button id="check-email-back" class="text-button" type="button">Back to sign in</button>
        </div>
      </div>
      <form id="resend-form" hidden>
        <label for="resend-email">Email</label>
        <input id="resend-email" name="email" type="email" autocomplete="email" required>
        <button id="resend-submit" class="button primary" type="submit">Send confirmation email</button>
        <button id="resend-back" class="text-button" type="button">Back to sign in</button>
      </form>
      <p id="auth-action-status" class="message" role="status"></p>
    `;
    byId("setup-content").innerHTML = `
      <div class="settings-panel">
        <p id="setup-status" class="message" role="status"></p>
        <div class="form-actions">
          <button id="setup-retry" class="button" type="button" hidden>Try again</button>
          <button id="setup-load-skip" class="text-button" type="button" hidden>Skip for now</button>
        </div>
        <form id="setup-form" class="settings-fields" hidden>
          <label for="setup-goal">Health goal</label>
          <select id="setup-goal" name="health_goal_id"></select>
          <div id="food-choices"></div>
          <p id="setup-allergy-notice" role="status" class="message"></p>
          <label for="setup-dislikes">Ingredients you dislike</label>
          <textarea id="setup-dislikes" rows="2" placeholder="Cilantro, olives" aria-describedby="setup-help"></textarea>
          <p id="setup-help" class="subtitle">Separate dislikes with commas or use one per line. Enter allergies above instead.</p>
          <div class="form-actions">
            <button id="setup-save" class="button primary" type="submit">Save preferences</button>
            <button id="setup-skip" class="text-button" type="button">Skip for now</button>
          </div>
        </form>
        <section id="energy-section" hidden>
          <button id="energy-toggle" type="button" class="text-button" aria-controls="energy-panel" aria-expanded="false">Daily calorie estimate (optional)</button>
          <div id="energy-panel" hidden>
            <p class="subtitle">Estimate the energy you need to maintain your weight. Measurements save separately from preferences. You choose whether to use this estimate each time you generate a plan.</p>
            <p id="energy-status" class="message" role="status"></p>
            <form id="energy-form" autocomplete="off" hidden>
              <fieldset class="settings-fields">
                <legend>Private measurements</legend>
                <label class="field">Age (years)<input name="age_years" type="number" inputmode="numeric" required min="19" max="120"></label>
                <label>Sex for calculation<select name="equation_sex" required>
                  <option value="">Choose or skip this estimate</option>
                  <option value="female">Female</option><option value="male">Male</option>
                </select></label>
                <label class="field">Height (cm)<input name="height_cm" type="number" inputmode="decimal" required min="100" max="250" step="0.01"></label>
                <label class="field">Weight (kg)<input name="weight_kg" type="number" inputmode="decimal" required min="25" max="350" step="0.01"></label>
                <label class="energy-wide">Usual activity including work, travel and exercise
                  <select name="activity_level" required>
                    <option value="">Unsure? Skip this estimate</option>
                    <option value="inactive">Inactive — mostly sitting</option>
                    <option value="low_active">Low active — some daily walking</option>
                    <option value="active">Active — regular movement or workouts</option>
                    <option value="very_active">Very active — heavy work or intensive training</option>
                  </select>
                </label>
                <label class="energy-wide energy-confirm"><input type="checkbox" required>
                  I’m 19 or older, not pregnant or breastfeeding and don’t need specialized nutrition. I agree to save my measurements for this estimate.
                </label>
                <div class="form-actions">
                  <button class="button primary" type="submit">Save and estimate</button>
                  <button class="text-button" id="energy-delete" type="button" hidden>Delete measurements</button>
                </div>
              </fieldset>
            </form>
            <button class="text-button" type="button" id="energy-close">Close without saving changes</button>
          </div>
        </section>
      </div>
    `;
    byId("energy-toggle").addEventListener("click", () => {
      if (byId("energy-panel").hidden) updateEnergy("GET");
      else closeEnergy();
    });
    byId("energy-close").addEventListener("click", () => {
      closeEnergy();
      byId("energy-toggle").focus();
    });
    byId("energy-form").addEventListener("submit", (event) => {
      event.preventDefault();
      updateEnergy("PUT");
    });
    byId("energy-delete").addEventListener("click", () => {
      const button = byId("energy-delete");
      if (button.textContent === "Confirm deletion") updateEnergy("DELETE");
      else button.textContent = "Confirm deletion";
    });
    byId("show-signup").addEventListener("click", () => showAuth("signUp"));
    byId("show-resend").addEventListener("click", showResend);
    byId("check-email-resend").addEventListener("click", showResend);
    for (const id of ["signup-back", "resend-back", "check-email-back"]) {
      byId(id).addEventListener("click", () => showAuth("signIn"));
    }
    byId("signup-form").addEventListener("submit", submitSignup);
    byId("resend-form").addEventListener("submit", submitResend);
    byId("setup-retry").addEventListener("click", () => {
      if (profileTask) loadSettings(profileTask.auth, profileTask.mode);
    });
    byId("setup-form").addEventListener("submit", (event) => {
      event.preventDefault();
      saveSettings(false);
    });
    byId("setup-skip").addEventListener("click", () => saveSettings(true));
    byId("setup-load-skip").addEventListener("click", () => saveSettings(true));
    readConfirmation();
  }

  function readConfirmation() {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("confirmation")) return;
    const status = url.searchParams.get("confirmation");
    url.searchParams.delete("confirmation");
    history.replaceState(history.state, "", url);
    if (status !== "confirmed" && status !== "failed") return;

    const notice = byId("account-notice");
    notice.hidden = false;
    if (status === "confirmed") {
      setMessage(notice, "Your email is confirmed. Sign in to continue.");
    } else {
      setMessage(notice, "That confirmation link could not be used. If you still need to confirm your email, request a new link.", true);
    }
  }

  function showAuth(view, focus = true) {
    publicRequest?.abort();
    publicRequest = null;
    const screen = authScreens[view];
    const signIn = byId("sign-in-form");
    signIn.closest(".sign-in-card").querySelector("h1").textContent = screen.heading;
    signIn.hidden = view !== "signIn";
    byId("sign-in-status").hidden = view !== "signIn";
    for (const { panel } of Object.values(authScreens)) byId(panel).hidden = panel !== screen.panel;
    if (view !== "signUp") {
      byId("signup-password").value = "";
      byId("signup-password-confirmation").value = "";
    }
    byId("signup-submit").disabled = false;
    byId("resend-submit").disabled = false;
    setMessage(byId("auth-action-status"), "");
    if (focus) byId(screen.focus).focus();
  }

  function showResend() {
    byId("resend-email").value = pendingEmail || byId("email").value;
    showAuth("resend");
  }

  async function submitSignup(event) {
    event.preventDefault();
    if (publicRequest) return;
    const user = Object.fromEntries(new FormData(event.currentTarget));
    for (const field of ["first_name", "last_name", "email"]) user[field] = user[field].trim();
    const status = byId("auth-action-status");
    if (!user.first_name || !user.last_name) {
      setMessage(status, "Enter your first and last name.", true);
      return;
    }
    if (user.password !== user.password_confirmation) {
      setMessage(status, "The passwords must match.", true);
      byId("signup-password-confirmation").focus();
      return;
    }

    const operation = new AbortController();
    publicRequest = operation;
    byId("signup-submit").disabled = true;
    setMessage(status, "Creating your account… This can take up to a minute.");
    try {
      const { data } = await request("/api/v1/signup", {
        auth: null,
        method: "POST",
        body: { registration: { user } },
        signal: operation.signal,
        timeout: accountRequestTimeout,
      });
      if (publicRequest !== operation) return;
      if (data?.status?.code !== 200) throw new Error("Unexpected signup response");
      pendingEmail = user.email;
      byId("email").value = user.email;
      byId("signup-form").reset();
      const { confirmation_delivery: delivery, message } = data.status;
      const emailInstructions = byId("check-email-copy");
      switch (delivery) {
        case "check_inbox":
          emailInstructions.textContent = typeof message === "string" && message.trim()
            ? message
            : "If this address can join Mealiably, check your inbox or request a new link.";
          break;
        case "retry":
          emailInstructions.textContent = "Your account was created. The confirmation email could not be sent. Choose Resend confirmation email to request a new link.";
          break;
        default:
          emailInstructions.textContent = `We sent a confirmation link to ${user.email}. Open it, then come back to sign in.`;
      }
      showAuth("checkEmail");
    } catch (error) {
      if (publicRequest !== operation) return;
      const message = error.status === 422
        ? "Could not create this account. Check your details or sign in if you already have an account."
        : "We couldn’t verify that signup finished. Check your inbox. If you didn’t get a link, go back to sign in and choose Resend confirmation email.";
      pendingEmail = user.email;
      setMessage(status, message, true);
    } finally {
      if (publicRequest === operation) {
        byId("signup-submit").disabled = false;
        publicRequest = null;
      }
    }
  }

  async function submitResend(event) {
    event.preventDefault();
    if (publicRequest) return;
    const email = byId("resend-email").value.trim();
    const operation = new AbortController();
    publicRequest = operation;
    const status = byId("auth-action-status");
    byId("resend-submit").disabled = true;
    setMessage(status, "Requesting a confirmation email… This can take up to a minute.");
    try {
      const { data, response } = await request("/api/v1/confirmation", {
        auth: null,
        method: "POST",
        body: { user: { email } },
        signal: operation.signal,
        timeout: accountRequestTimeout,
      });
      if (publicRequest !== operation) return;
      if (response.status !== 202 || data?.status !== "accepted") throw new Error("Unexpected resend response");
      setMessage(status, "Check your inbox and spam folder for a confirmation link.");
    } catch {
      if (publicRequest === operation) setMessage(status, "We couldn’t verify that a new link was sent. Check your inbox or try again.", true);
    } finally {
      if (publicRequest === operation) {
        byId("resend-submit").disabled = false;
        publicRequest = null;
      }
    }
  }

  function profilePath(auth) {
    return `/api/v1/users/${auth.user.id}/user_profile`;
  }

  function isCurrent(task) {
    return profileTask === task && getSession() === task.auth && !task.controller.signal.aborted;
  }

  function profileStatus(message, { error = false, retry = false, canSkip = false } = {}) {
    setMessage(byId("setup-status"), message, error);
    byId("setup-retry").hidden = !retry;
    byId("setup-load-skip").hidden = !canSkip;
  }

  function setSaving(busy) {
    for (const id of ["setup-save", "setup-skip", "setup-retry", "setup-load-skip", "setup-goal", "setup-dislikes"]) {
      byId(id).disabled = busy;
    }
    for (const group of byId("food-choices").querySelectorAll("fieldset")) group.disabled = busy;
  }

  function closeEnergy() {
    profileTask?.energyRequest?.abort();
    byId("energy-panel").hidden = true;
    byId("energy-toggle").setAttribute("aria-expanded", "false");
    byId("energy-form").reset();
    byId("energy-status").textContent = "";
    byId("energy-delete").textContent = "Delete measurements";
  }

  async function updateEnergy(method) {
    const task = profileTask;
    if (!task || !isCurrent(task)) return;
    const form = byId("energy-form");
    const status = byId("energy-status");
    const remove = byId("energy-delete");
    const fields = form.querySelector("fieldset");
    const body = method === "PUT"
      ? { energy_profile: { ...Object.fromEntries(new FormData(form)), eligible: true } }
      : undefined;
    const controller = new AbortController();
    task.energyRequest = controller;
    const { signal } = controller;
    byId("energy-toggle").setAttribute("aria-expanded", "true");
    byId("energy-panel").hidden = false;
    form.hidden = method === "GET";
    fields.disabled = true;
    form.querySelector("input[type=checkbox]").checked = false;
    remove.textContent = "Delete measurements";
    setMessage(status, method === "GET" ? "Loading measurements…" : "Updating measurements…");
    try {
      const { data } = await request(`/api/v1/users/${task.auth.user.id}/energy_profile`, { auth: task.auth, signal, method, body });
      if (signal.aborted || !isCurrent(task)) return;
      if (method !== "DELETE" && !["not_set", "estimated", "needs_review"].includes(data?.status)) throw new Error();
      form.reset();
      const profile = data?.energy_profile;
      for (const input of form.querySelectorAll("[name]")) input.value = profile?.[input.name] ?? "";
      remove.hidden = !profile;
      form.hidden = false;
      let message = method === "DELETE" ? "Measurements deleted." : "";
      if (data?.status === "needs_review") message = "Review your measurements and save again for an updated estimate.";
      if (data?.status === "estimated" && Number.isFinite(data.estimated_daily_kcal)) {
        message = `Estimated maintenance: ${data.estimated_daily_kcal.toLocaleString("en-US")} kcal/day. Your actual needs may vary.`;
      }
      setMessage(status, message);
    } catch {
      if (signal.aborted || !isCurrent(task)) return;
      setMessage(status, "Couldn’t confirm your measurements. Close and reopen to check or try again.", true);
    } finally {
      if (!signal.aborted && isCurrent(task)) fields.disabled = false;
    }
  }

  async function loadSettings(auth, mode) {
    closeEnergy();
    byId("energy-section").hidden = true;
    profileTask?.controller.abort();
    const task = { auth, mode, controller: new AbortController(), profile: null, saving: false };
    profileTask = task;
    const signal = task.controller.signal;
    byId("setup-form").hidden = true;
    setSaving(false);
    profileStatus("Loading your preferences…");
    try {
      const { data: profile } = await request(profilePath(auth), { auth, signal });
      if (!isCurrent(task)) return;
      if (!profile || String(profile.id) !== String(auth.user.id)) throw new Error("Unexpected profile");
      task.pending = onAllergyStatus(profile.allergy_status) === "pending";
      if (mode === "onboarding" && profile.onboarding_finished_at !== null) {
        onReady(auth);
        return;
      }

      task.profile = profile;
      if (mode === "onboarding") onNeedsSetup(auth);
      const { data: goals } = await request("/api/v1/health_goals", { auth: null, signal });
      if (!isCurrent(task)) return;
      if (!Array.isArray(goals)) throw new Error("Unexpected goals");
      task.loadingOptions = true;
      const { data: options } = await request("/api/v1/food_preferences/options", { auth, signal });
      if (!isCurrent(task)) return;
      for (const group of Object.keys(choiceGroups)) {
        if (!Array.isArray(options?.[group]) || !options[group].length ||
            options[group].some(item => !item?.label || !item.value || !Array.isArray(item.aliases))) {
          throw new Error("Unexpected food choices");
        }
      }
      task.options = options;
      renderSettings(task, goals);
    } catch {
      if (!isCurrent(task)) return;
      if (mode === "onboarding") onNeedsSetup(auth);
      const message = task.loadingOptions ? "Could not load food choices. Try again." : task.profile
        ? "Could not load health goals. Try again."
        : "Could not load your preferences. Try again.";
      profileStatus(message, { error: true, retry: true, canSkip: Boolean(task.profile) && mode === "onboarding" });
    }
  }

  function renderSettings(task, goals) {
    const profile = task.profile;
    const select = byId("setup-goal");
    select.replaceChildren(new Option("No goal selected", ""));
    for (const goal of goals) select.add(new Option(goal.goal_name, goal.id));
    if (profile.health_goal && !goals.some((goal) => String(goal.id) === String(profile.health_goal_id))) {
      select.add(new Option(profile.health_goal.goal_name, profile.health_goal_id));
    }
    select.value = profile.health_goal_id == null ? "" : String(profile.health_goal_id);
    fillCollections(task);
    byId("setup-skip").hidden = task.mode !== "onboarding";
    byId("setup-form").hidden = false;
    byId("energy-section").hidden = false;
    profileStatus("");
  }

  function fillCollections(task) {
    const { profile, options } = task;
    byId("setup-dislikes").value = profile.disliked_ingredients.map(row => row.ingredient_name).join("\n");
    const container = byId("food-choices");
    container.replaceChildren();
    const controls = {};
    function add(group, title, checked, description = "") {
      const label = document.createElement("label");
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = checked;
      label.append(input, title);
      if (description) {
        const hint = document.createElement("small");
        hint.textContent = description;
        hint.id = "food-hint-" + container.querySelectorAll("small").length;
        input.setAttribute("aria-describedby", hint.id);
        input.setAttribute("aria-label", title);
        label.append(hint);
      }
      controls[group].append(label);
      return input;
    }
    for (const [key, title] of Object.entries(choiceGroups)) {
      const group = document.createElement("fieldset");
      const legend = document.createElement("legend");
      legend.textContent = title;
      controls[key] = document.createElement("div");
      group.append(legend, controls[key]);
      container.append(group);
    }
    function choices(groups, rows, field) {
      const remaining = new Set(rows);
      const result = [];
      for (const group of groups) {
        for (const option of options[group]) {
          const keys = [option.value, ...option.aliases].map(choiceKey);
          const records = [...remaining].filter(row => keys.includes(choiceKey(row[field])));
          for (const row of records) remaining.delete(row);
          const input = add(group, option.label, records.length > 0, option.description);
          result.push({ input, records, group, value: option.value });
        }
      }
      for (const record of remaining) {
        const input = add(groups[0], "Saved: " + (record[field] || "Unnamed entry"), true,
          "Unrecognized entry. Uncheck only to remove or correct it.");
        result.push({ input, records: [record], group: groups[0], unknown: true });
      }
      return result;
    }
    const noDietRows = profile.dietary_preferences.filter(row => row.pref_name?.trim().toLowerCase() === "none");
    const diets = choices(["dietary_restrictions", "preferences"],
      profile.dietary_preferences.filter(row => !noDietRows.includes(row)), "pref_name");
    const noDiet = add("dietary_restrictions", "No dietary restrictions", noDietRows.length > 0);
    const allergies = choices(["allergies"], profile.allergies, "allergy_name");
    const none = add("allergies", "No known allergies", profile.allergy_status === "none");
    const unlisted = add("allergies", "My allergy is not listed", profile.allergy_status === "needs_review",
      "Immediately pauses AI recommendations. No allergy name is requested.");
    const confirm = add("allergies", "Confirm allergy review", false, "I have reviewed my current allergy selections.");
    const selected = choices => choices.some(({ input }) => input.checked);
    const restrictions = diets.filter(choice => choice.group === "dietary_restrictions");
    function refresh() {
      profileStatus("");
      noDiet.disabled = !noDiet.checked && selected(restrictions);
      for (const { input } of restrictions) input.disabled = noDiet.checked && !input.checked;
      none.disabled = !none.checked && (selected(allergies) || unlisted.checked);
      for (const { input } of allergies) input.disabled = none.checked && !input.checked;
      const removing = allergies.some(row => row.records.length && !row.input.checked);
      confirm.parentElement.hidden = !(removing || (!unlisted.checked && (task.pending || profile.allergy_status === "needs_review" ||
        (profile.allergy_status === "unanswered" && profile.allergies.length))));
    }
    task.choices = { diets: [...diets, { input: noDiet, value: "none", records: noDietRows }],
      allergies, none, unlisted, confirm };
    task.changedAllergies = false;
    controls.dietary_restrictions.onchange = refresh;
    controls.allergies.onchange = event => {
      task.changedAllergies = true;
      if (event.target !== confirm) confirm.checked = false;
      if (event.target === unlisted && unlisted.checked) none.checked = false;
      onAllergyStatus("pending");
      refresh();
      if (event.target === unlisted && unlisted.checked) markUnlisted(task);
      else allergyNotice("Save your allergy changes before requesting recommendations.");
    };
    refresh();
    allergyNotice(unlisted.checked ? "Recommendations are paused for allergy review." :
      task.pending ? "Review and confirm your unsaved allergy choices." : "");
  }

  function allergyNotice(message) {
    setMessage(byId("setup-allergy-notice"), message, Boolean(message));
  }

  async function markUnlisted(task) {
    task.saving = true;
    setSaving(true);
    allergyNotice("Pausing recommendations…");
    try {
      const { data } = await request(profilePath(task.auth), {
        auth: task.auth, method: "PATCH", signal: task.controller.signal,
        body: { user: { allergy_status: "needs_review" } },
      });
      if (!isCurrent(task)) return;
      if (String(data?.id) !== String(task.auth.user.id) || data.allergy_status !== "needs_review") throw new Error();
      task.profile.allergy_status = data.allergy_status;
      task.pending = false;
      onAllergyStatus(data.allergy_status, true);
      allergyNotice("Recommendations are paused. Your unlisted allergy is not covered.");
    } catch {
      if (!isCurrent(task)) return;
      task.pending = true;
      allergyNotice("Could not confirm your allergy update. Other devices may still use old settings. Save to retry.");
    } finally {
      if (isCurrent(task)) {
        task.saving = false;
        setSaving(false);
      }
    }
  }

  async function saveSettings(skip) {
    const task = profileTask;
    if (!task?.profile || !isCurrent(task) || task.saving || (skip && task.mode !== "onboarding")) return;
    if (skip && task.changedAllergies) {
      allergyNotice("Save your allergy changes before continuing.");
      return;
    }
    const user = {};
    if (task.mode === "onboarding") user.onboarding_finished = true;
    if (!skip) {
      const selected = byId("setup-goal").value;
      user.health_goal_id = selected ? Number(selected) : null;
      const { diets, allergies, none, unlisted, confirm } = task.choices;
      if (unlisted.checked && task.pending) return markUnlisted(task);
      const dietChanges = choiceChanges(diets, "pref_name");
      if (dietChanges.length) user.dietary_preferences_attributes = dietChanges;
      const dislikes = collectionChanges(task.profile.disliked_ingredients, "ingredient_name", byId("setup-dislikes").value);
      if (dislikes.length) user.disliked_ingredients_attributes = dislikes;
      if (task.changedAllergies || task.pending) {
        if (!confirm.parentElement.hidden && !confirm.checked) return allergyNotice("Confirm your allergy review before saving.");
        if (!unlisted.checked && !none.checked && !allergies.some(row => row.input.checked)) {
          return allergyNotice("Select your allergies or choose No known allergies.");
        }
        if (!unlisted.checked && allergies.some(row => row.input.checked && row.unknown)) {
          return allergyNotice("Review the unrecognized allergy or select My allergy is not listed.");
        }
        const changes = choiceChanges(allergies, "allergy_name");
        if (changes.length) user.allergies_attributes = changes;
        user.allergy_status = unlisted.checked ? "needs_review" : none.checked ? "none" : "listed";
        if (!unlisted.checked && task.profile.allergy_status === "needs_review") user.resolve_allergy_review = true;
      }
    }

    task.saving = true;
    setSaving(true);
    profileStatus(skip ? "Continuing…" : "Saving your preferences…");
    try {
      const { data: profile } = await request(profilePath(task.auth), {
        auth: task.auth,
        method: "PATCH",
        body: { user },
        signal: task.controller.signal,
      });
      if (!isCurrent(task)) return;
      if (!profile || String(profile.id) !== String(task.auth.user.id)) throw new Error("Unexpected profile");
      task.profile = profile;
      if (user.allergy_status && profile.allergy_status !== user.allergy_status) throw new Error();
      if (user.allergy_status) {
        task.pending = false;
        onAllergyStatus(profile.allergy_status, true);
      }
      if (task.mode === "onboarding") {
        if (!profile.onboarding_finished_at) throw new Error("Onboarding was not saved");
        closeEnergy();
        onReady(task.auth);
      } else {
        fillCollections(task);
        profileStatus("Preferences saved.");
      }
    } catch (error) {
      if (isCurrent(task)) {
        const formAvailable = !byId("setup-form").hidden;
        const message = error.status === 422 && ["unsupported_food_profile", "allergy_review_required"].includes(error.code)
          ? error.message : "Could not save your preferences. Try again.";
        profileStatus(message, {
          error: true, retry: !formAvailable, canSkip: !formAvailable && task.mode === "onboarding",
        });
      }
    } finally {
      if (isCurrent(task)) {
        task.saving = false;
        setSaving(false);
      }
    }
  }

  function reset() {
    closeEnergy();
    byId("energy-section").hidden = true;
    profileTask?.controller.abort();
    profileTask = null;
    pendingEmail = "";
    byId("signup-form").reset();
    byId("resend-form").reset();
    byId("check-email-copy").textContent = "";
    byId("setup-form").reset();
    byId("food-choices").replaceChildren();
    byId("setup-dislikes").value = "";
    allergyNotice("");
    byId("setup-form").hidden = true;
    profileStatus("");
    showAuth("signIn", false);
  }

  return {
    initialize,
    enter(auth) {
      showAuth("signIn", false);
      return loadSettings(auth, "onboarding");
    },
    openSettings: (auth) => loadSettings(auth, "settings"),
    reset,
  };
}

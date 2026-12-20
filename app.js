import { accountRequestTimeout, createAccountUI } from "./account.js";
import { createPantryUI } from "./pantry.js";
import { createRecipeDetails } from "./recipe-details.js";

const apiOrigin = new URL(document.querySelector('meta[name="meal-planner-api"]').content).origin;
const sessionKey = "dayplate.session";
const savedSelectionKey = "dayplate.selection";
const mealNames = { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner" };
const mealOrder = Object.keys(mealNames);
const photoText = {
  pending: "Preparing your meal photo…",
  failed: "Meal photo unavailable",
};
const pollInterval = 2400;
const pollDuration = 300_000;
const swapTimeout = 60_000;
const eggCountUnits = new Set(["count", "each", "egg", "eggs", "item", "items", "piece", "pieces", "unit", "units"]);
const swapMessages = {
  loading: "Looking for an ingredient swap… This can take up to a minute.",
  no_suggestion: "No swap suggestion found.",
  timed_out: "This swap took too long. You can try again.",
  error: "Could not find a swap right now. You can try again.",
};

const byId = (id) => document.getElementById(id);
const signInForm = byId("sign-in-form");
const generateButton = byId("generate-button");
const fullDayMaintenance = byId("full-day-maintenance");
const photoPlaceholder = byId("photo-placeholder");
const photoImage = byId("photo-image");
const savedList = byId("saved-list");
const ingredientSwaps = new Map();
const views = ["planner", "pantry", "saved", "setup"];

let session = restoreSession();
let currentPlan = null;
let selectedMealId = null;
let currentView = "planner";
let generating = false;
let savedRequest = null;
let photoPolling = null;
let currentPhoto = null;
let setupRequired = false;
let recoveryRequired = false;
let pendingGenerationKey = null;
let recoveryPlanId = null;
let pantryNeedsRefresh = false;
let pantryRevision = 0;
let allergyStatus = "unanswered";

const account = createAccountUI({
  request, byId, setMessage, getSession: () => session,
  onNeedsSetup: () => byId("setup-heading").focus(),
  onReady: finishSetup,
  onAllergyStatus,
});
const pantry = createPantryUI({
  request, byId, setMessage, getSession: () => session,
  onPantryChanged: (auth) => {
    if (session !== auth) return;
    pantryRevision++;
    pantryNeedsRefresh = true;
    refreshPantryPreview();
  },
});
const recipeDetails = createRecipeDetails({ request, byId, setMessage, getSession: () => session });

function readStorage(key) {
  try {
    return JSON.parse(sessionStorage.getItem(key));
  } catch {
    return null;
  }
}

function writeStorage(key, value) {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Keep the open page usable when session storage is unavailable.
  }
}

function validId(value) {
  return /^[1-9][0-9]*$/.test(String(value));
}

function restoreSession() {
  const stored = readStorage(sessionKey);
  return validId(stored?.user?.id) && typeof stored.token === "string" && stored.token
    ? stored
    : null;
}

function setMessage(element, message, error = false) {
  element.dataset.error = String(error);
  if (element.textContent !== message) element.textContent = message;
}

class ApiError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request(path, { auth = session, method = "GET", body, signal, generationKey, timeout = 15_000 } = {}) {
  const url = new URL(path, apiOrigin);
  if (url.origin !== apiOrigin) throw new Error("Unexpected API origin");
  const timeoutSignal = AbortSignal.timeout(timeout);
  const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const response = await fetch(url, {
    method,
    headers: {
      Accept: "application/json",
      ...(auth && { Authorization: `Bearer ${auth.token}` }),
      ...(body !== undefined && { "Content-Type": "application/json" }),
      ...(generationKey && { "Idempotency-Key": generationKey }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
    redirect: "error",
    signal: requestSignal,
  });
  const data = await response.json().catch(() => null);
  requestSignal.throwIfAborted();
  if (!response.ok) {
    if (auth && session === auth && response.status === 401) {
      showSignIn("Your session ended. Sign in again.");
    }
    const details = [data?.message, data?.status?.message, data?.error, data?.errors?.[0]]
      .find((value) => typeof value === "string");
    throw new ApiError(response.status, details, data?.code);
  }
  return { response, data };
}

function planPath(auth, id) {
  const path = `/api/v1/users/${auth.user.id}/meal_plans`;
  return id === undefined ? path : `${path}/${id}`;
}

function recoveryKey(auth) {
  return `dayplate.pending-generation.${auth.user.id}`;
}

function needsReview() {
  return allergyStatus !== "none" && allergyStatus !== "listed";
}

function onAllergyStatus(status, confirmed = false) {
  if (!session) return "unanswered";
  // Keep only a pause flag, never allergy names or measurements.
  const key = `dayplate.pending-review.${session.user.id}`;
  if (confirmed) writeStorage(key, null);
  if (status === "pending") writeStorage(key, true);
  const pending = !confirmed && (readStorage(key) || allergyStatus === "pending");
  allergyStatus = pending && status !== "needs_review" ? "pending" : status;
  if (needsReview()) {
    fullDayMaintenance.checked = false;
    clearIngredientSwaps();
  }
  updateGenerationRecovery();
  document.querySelectorAll(".swap-control").forEach(paintSwapControl);
  return allergyStatus;
}

function clearGenerationRecovery(auth) {
  writeStorage(recoveryKey(auth), null);
  recoveryRequired = false;
  pendingGenerationKey = null;
  recoveryPlanId = null;
  byId("dismiss-generation-recovery").hidden = true;
  updateGenerationRecovery();
}

function showSignIn(message = "") {
  session = null;
  allergyStatus = "unanswered";
  generating = false;
  setupRequired = false;
  recoveryRequired = false;
  pendingGenerationKey = null;
  recoveryPlanId = null;
  pantryNeedsRefresh = false;
  pantryRevision = 0;
  account.reset();
  fullDayMaintenance.checked = false;
  pantry.reset();
  savedRequest?.abort();
  savedRequest = null;
  stopPhotoPolling();
  clearPhoto();
  clearIngredientSwaps();
  currentPlan = null;
  selectedMealId = null;
  renderPlan();
  savedList.replaceChildren();
  byId("account-name").textContent = "";
  byId("photo-status").textContent = "";
  byId("planner-status").textContent = "";
  byId("saved-status").textContent = "";
  updateGenerationRecovery();
  generateButton.textContent = "Generate meal plan";
  writeStorage(sessionKey, null);
  writeStorage(savedSelectionKey, null);
  byId("app-view").hidden = true;
  byId("sign-in-view").hidden = false;
  setMessage(byId("sign-in-status"), message, Boolean(message));
  byId("email").focus();
}

function beginSession(auth) {
  setupRequired = true;
  const pending = readStorage(recoveryKey(auth));
  byId("dismiss-generation-recovery").hidden = true;
  pendingGenerationKey = typeof pending === "string" ? pending : null;
  recoveryRequired = pending === true || pendingGenerationKey !== null;
  recoveryPlanId = null;
  byId("sign-in-view").hidden = true;
  byId("app-view").hidden = false;
  byId("account-name").textContent = auth.user.first_name || auth.user.email || "";
  byId("setup-heading").textContent = "Set up your meal planner";
  currentView = "setup";
  updateView();
  account.enter(auth);
}

function finishSetup(auth) {
  if (auth !== session) return;
  setupRequired = false;
  showPlanner();
  const selection = readStorage(savedSelectionKey);
  if (!currentPlan && String(selection?.userId) === String(auth.user.id) && validId(selection?.planId)) {
    openPlan(selection.planId, { restore: true, mealId: selection.mealId });
  }
}

function showPlanner() {
  if (!session || setupRequired) return;
  savedRequest?.abort();
  savedRequest = null;
  currentView = "planner";
  updateView();
  renderPlan();
  startPhotoPolling(true);
  byId("planner-heading").focus();
  refreshPantryPreview();
}

function refreshPantryPreview() {
  if (currentPlan && currentView === "planner" && pantryNeedsRefresh && !generating && !savedRequest) {
    openPlan(currentPlan.id, { restore: true, mealId: selectedMealId });
  }
}

signInForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = byId("sign-in-button");
  if (button.disabled) return;
  const form = new FormData(signInForm);
  button.disabled = true;
  setMessage(byId("sign-in-status"), "Signing in… This can take up to a minute.");
  try {
    const { data, response } = await request("/api/v1/login", {
      auth: null,
      method: "POST",
      body: { user: { email: form.get("email").trim().toLowerCase(), password: form.get("password") } },
      timeout: accountRequestTimeout,
    });
    const token = (response.headers.get("Authorization") || data?.status?.token || "").replace(/^Bearer\s+/i, "");
    const user = data?.status?.data?.user;
    if (!token || !validId(user?.id)) throw new Error("Incomplete login response");
    session = { token, user };
    writeStorage(sessionKey, session);
    beginSession(session);
  } catch (error) {
    const message = error instanceof ApiError && error.status === 401
      ? error.message || "Check your email and password."
      : "Could not sign in. Please try again.";
    setMessage(byId("sign-in-status"), message, true);
  } finally {
    button.disabled = false;
    byId("password").value = "";
  }
});

byId("sign-out-button").addEventListener("click", () => {
  const auth = session;
  showSignIn();
  request("/api/v1/logout", { auth, method: "DELETE" }).catch(() => {});
});

function updateView() {
  for (const view of views) {
    byId(view + "-view").hidden = currentView !== view;
    const nav = byId(view + "-nav");
    nav.setAttribute("aria-current", currentView === view ? "page" : "false");
    nav.hidden = setupRequired;
  }
  if (currentView !== "planner") {
    stopPhotoPolling();
    recipeDetails.clear();
  }
  updateGenerationRecovery();
}

byId("planner-nav").addEventListener("click", showPlanner);
byId("saved-nav").addEventListener("click", showSavedPlans);
byId("check-saved-plans").addEventListener("click", showSavedPlans);
byId("dismiss-generation-recovery").addEventListener("click", () => clearGenerationRecovery(session));
byId("pantry-nav").addEventListener("click", () => {
  if (!session || setupRequired) return;
  savedRequest?.abort();
  currentView = "pantry";
  updateView();
  byId("pantry-heading").focus();
  pantry.open(session);
});
byId("setup-nav").addEventListener("click", () => {
  if (!session || setupRequired) return;
  savedRequest?.abort();
  currentView = "setup";
  byId("setup-heading").textContent = "Your preferences";
  updateView();
  byId("setup-heading").focus();
  account.openSettings(session);
});

async function showSavedPlans() {
  if (!session || setupRequired) return;
  const auth = session;
  currentView = "saved";
  updateView();
  stopPhotoPolling();
  byId("saved-heading").focus();
  savedRequest?.abort();
  const controller = new AbortController();
  savedRequest = controller;
  savedList.replaceChildren();
  setMessage(byId("saved-status"), "Loading saved plans…");
  try {
    const recoveryMessage = recoveryRequired && pendingGenerationKey
      ? await checkPendingGeneration(auth, controller.signal)
      : null;
    if (controller.signal.aborted || session !== auth) return;
    const { data } = await request(planPath(auth), { auth, signal: controller.signal });
    if (controller.signal.aborted || session !== auth) return;
    if (!Array.isArray(data)) throw new Error("Unexpected saved plans");
    if (recoveryRequired && !pendingGenerationKey) {
      const ids = data.map((plan) => plan.id).filter(validId).map(Number);
      recoveryPlanId = ids.length ? String(Math.max(...ids)) : null;
      if (recoveryPlanId) updateGenerationRecovery();
      else clearGenerationRecovery(auth);
    }
    renderSavedPlans(data);
    if (recoveryMessage) setMessage(byId("saved-status"), recoveryMessage);
  } catch {
    if (!controller.signal.aborted && session === auth) {
      setMessage(byId("saved-status"), "Could not load saved plans. Try again.", true);
    }
  } finally {
    if (savedRequest === controller) savedRequest = null;
  }
}

async function checkPendingGeneration(auth, signal) {
  byId("dismiss-generation-recovery").hidden = true;
  try {
    const { data } = await request(`${planPath(auth)}/generation_status`, { auth, signal, generationKey: pendingGenerationKey });
    if (signal.aborted || session !== auth || !recoveryRequired) return;
    if (!validId(data?.id)) throw new Error("Unexpected generation status");
    recoveryPlanId = String(data.id);
    updateGenerationRecovery();
  } catch (error) {
    if (signal.aborted || session !== auth) return;
    if (error.code === "generation_in_progress") {
      return "Your request is still running. Check Saved Plans again in a moment.";
    }
    if (error.code === "generation_uncertain") {
      byId("dismiss-generation-recovery").hidden = false;
      return "Mealiably couldn’t verify whether this request saved. Review your plans before starting another.";
    }
    if (error.code === "unsupported_food_profile" || error.code === "allergy_review_required") {
      if (error.code === "allergy_review_required") onAllergyStatus("unanswered");
      clearGenerationRecovery(auth);
      return `No new plan was saved. ${error.message}`;
    }
    if (["generation_not_found", "generation_plan_deleted", "maintenance_unavailable", "maintenance_not_met",
      "generation_rejected", "generation_provider_error"].includes(error.code)) {
      clearGenerationRecovery(auth);
      return "This request has no saved plan. You can return to the planner to try again.";
    }
    return "Could not check this request. Try Check Saved Plans again.";
  }
}

function renderSavedPlans(plans) {
  const orderedPlans = plans.filter((plan) => validId(plan.id)).sort((a, b) => Number(b.id) - Number(a.id));
  setMessage(byId("saved-status"), orderedPlans.length ? "" : "You haven’t saved a meal plan yet.");
  for (const plan of orderedPlans) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "saved-plan";
    const date = document.createElement("strong");
    const dateLabel = formatDate(plan.start_date) || "Meal plan";
    date.textContent = String(plan.id) === recoveryPlanId ? "Recovered plan · " + dateLabel : dateLabel;
    const details = document.createElement("span");
    details.textContent = planMeals(plan).map(recipeTitle).join(" · ");
    button.append(date, details);
    button.addEventListener("click", () => openPlan(plan.id));
    savedList.append(button);
  }
}

async function openPlan(id, { restore = false, mealId } = {}) {
  const auth = session;
  savedRequest?.abort();
  const controller = new AbortController();
  savedRequest = controller;
  const openingPantryRevision = pantryRevision;
  let opened = false;
  const status = byId(restore ? "planner-status" : "saved-status");
  setMessage(status, "Opening meal plan…");
  try {
    const { data } = await request(planPath(auth, id), { auth, signal: controller.signal });
    if (controller.signal.aborted || session !== auth) return;
    if (!data?.data || String(data.data.id) !== String(id)) throw new Error("Unexpected meal plan");
    if (!restore && recoveryPlanId === String(id)) clearGenerationRecovery(auth);
    setMessage(status, "");
    currentView = "planner";
    updateView();
    setPlan(data.data, mealId);
    pantryNeedsRefresh = pantryRevision !== openingPantryRevision;
    opened = true;
    if (!restore) byId("planner-heading").focus();
  } catch {
    if (!controller.signal.aborted && session === auth) {
      setMessage(status, "Could not open this plan. Check Saved plans to try again.", true);
    }
  } finally {
    if (savedRequest === controller) {
      savedRequest = null;
      if (opened) refreshPantryPreview();
    }
  }
}

generateButton.addEventListener("click", async () => {
  if (!session || generating || recoveryRequired || setupRequired || needsReview()) return;
  const auth = session;
  const startingPlan = currentPlan;
  const body = fullDayMaintenance.checked ? { full_day_maintenance: true } : undefined;
  fullDayMaintenance.checked = false;
  const generatingPantryRevision = pantryRevision;
  savedRequest?.abort();
  savedRequest = null;
  generating = true;
  byId("dismiss-generation-recovery").hidden = true;
  pendingGenerationKey = crypto.randomUUID();
  writeStorage(recoveryKey(auth), pendingGenerationKey);
  updateGenerationRecovery();
  generateButton.textContent = "Generating meal plan…";
  setMessage(byId("planner-status"), "");
  try {
    const { data } = await request(`${planPath(auth)}/generate`, { auth, method: "POST", body, generationKey: pendingGenerationKey, timeout: 180_000 });
    if (session !== auth) return;
    if (!validId(data?.id) || !Array.isArray(data.meal_plan_recipes)) throw new Error("Unexpected meal plan");
    clearGenerationRecovery(auth);
    if (currentView === "planner" && currentPlan === startingPlan && !savedRequest) {
      setPlan(data);
      pantryNeedsRefresh = pantryRevision !== generatingPantryRevision;
    } else if (currentView === "saved" && !savedRequest) {
      showSavedPlans();
    }
  } catch (error) {
    if (session === auth) {
      if (error instanceof ApiError && error.status === 422 &&
          ["unsupported_food_profile", "allergy_review_required"].includes(error.code)) {
        if (error.code === "allergy_review_required") onAllergyStatus("unanswered");
        clearGenerationRecovery(auth);
        setMessage(byId("planner-status"), `No new plan was saved. ${error.message}`, true);
        return;
      }
      if (body && error instanceof ApiError && error.status === 422 &&
          ["maintenance_unavailable", "maintenance_not_met"].includes(error.code)) {
        clearGenerationRecovery(auth);
        const reason = error.code === "maintenance_unavailable"
          ? "Review your daily calorie estimate in Settings."
          : "We couldn’t match your estimate. You can try a regular plan instead.";
        setMessage(byId("planner-status"), `No new plan was saved. ${reason}`, true);
        return;
      }
      recoveryRequired = true;
      updateGenerationRecovery();
    }
  } finally {
    if (session === auth) {
      generating = false;
      updateGenerationRecovery();
      generateButton.textContent = "Generate meal plan";
      refreshPantryPreview();
    }
  }
});

function updateGenerationRecovery() {
  const notice = byId("allergy-notice");
  notice.hidden = !needsReview() || !["planner", "saved"].includes(currentView);
  const reason = allergyStatus === "pending" ? "Your allergy changes are not saved. Other devices may still use old settings."
    : allergyStatus === "needs_review" ? "Your unlisted allergy is not covered." : "Recommendations are paused.";
  setMessage(notice, `${reason} Review allergies in Settings. Saved meals have not been checked against new restrictions.`, true);
  generateButton.disabled = generating || recoveryRequired || needsReview();
  fullDayMaintenance.disabled = generateButton.disabled;
  byId("generation-recovery").hidden = !recoveryRequired || !["planner", "saved"].includes(currentView);
  byId("generation-recovery-message").textContent = recoveryPlanId && currentView === "saved"
    ? (pendingGenerationKey ? "Open the recovered meal plan to continue." : "Open the newest saved plan to check whether your meals are there.")
    : "Mealiably couldn’t confirm whether your meal plan saved.";
}

function formatDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? "")) return "";
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(date.getTime())) return "";
  return new Intl.DateTimeFormat(undefined, {
    weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC",
  }).format(date);
}

function planMeals(plan) {
  const meals = Array.isArray(plan?.meal_plan_recipes) ? plan.meal_plan_recipes : [];
  return meals
    .filter((meal) => mealOrder.includes(meal?.meal_type) && (meal.recipe || meal.recipe_unavailable === true))
    .map((meal) => meal.recipe_unavailable === true && meal.recipe ? { ...meal, recipe: null } : meal)
    .sort((a, b) => mealOrder.indexOf(a.meal_type) - mealOrder.indexOf(b.meal_type));
}

function mealIdFor(meal) {
  return String(meal.id ?? `${meal.meal_type}-${meal.recipe?.id ?? "unavailable"}`);
}

function recipeTitle(meal) {
  return meal.recipe?.title || (meal.recipe ? "Recipe" : "Recipe unavailable");
}

function setPlan(plan, mealId) {
  stopPhotoPolling();
  clearPhoto();
  if (String(plan.id) !== String(currentPlan?.id)) clearIngredientSwaps();
  currentPlan = plan;
  const meals = planMeals(plan);
  const selected = meals.find((meal) => mealIdFor(meal) === mealId) ?? meals[0];
  selectedMealId = selected ? mealIdFor(selected) : null;
  rememberSelection();
  renderPlan();
  startPhotoPolling();
}

function rememberSelection() {
  writeStorage(savedSelectionKey, {
    userId: session.user.id, planId: currentPlan.id, mealId: selectedMealId,
  });
}

function renderPlan() {
  const meals = planMeals(currentPlan);
  const formattedDate = formatDate(currentPlan?.start_date);
  byId("plan-date").textContent = formattedDate;
  byId("plan-date").hidden = !formattedDate;
  byId("empty-plan").hidden = Boolean(meals.length);
  byId("active-plan").hidden = !meals.length;
  byId("empty-plan").querySelector("h2").textContent = currentPlan
    ? "This plan has no recipes"
    : "Plan a day of meals";
  byId("empty-plan").querySelector("p").hidden = Boolean(currentPlan);

  const schedule = byId("meal-schedule");
  const summary = byId("summary-meals");
  schedule.replaceChildren();
  summary.replaceChildren();
  if (!meals.length) {
    byId("recipe-title").textContent = "";
    byId("ingredients").replaceChildren();
    recipeDetails.clear();
    return;
  }
  byId("summary-count").textContent = `${meals.length} ${meals.length === 1 ? "meal" : "meals"}`;
  for (const meal of meals) {
    const label = mealNames[meal.meal_type];
    const button = document.createElement("button");
    button.type = "button";
    button.className = "meal-button";
    button.textContent = label;
    button.dataset.mealId = mealIdFor(meal);
    button.setAttribute("aria-controls", "recipe-panel");
    button.addEventListener("click", () => {
      if (selectedMealId === button.dataset.mealId) {
        recipeDetails.render(meal);
        return;
      }
      selectedMealId = button.dataset.mealId;
      rememberSelection();
      renderSelectedMeal();
    });
    schedule.append(button);

    const item = document.createElement("li");
    const name = document.createElement("strong");
    name.textContent = label;
    item.append(name, recipeTitle(meal));
    summary.append(item);
  }
  renderSelectedMeal();
}

function selectedMeal() {
  return planMeals(currentPlan).find((meal) => mealIdFor(meal) === selectedMealId);
}

function renderSelectedMeal() {
  const meal = selectedMeal();
  if (!meal) return;
  for (const button of byId("meal-schedule").children) {
    button.setAttribute("aria-pressed", String(button.dataset.mealId === selectedMealId));
  }
  byId("recipe-type").textContent = mealNames[meal.meal_type];
  byId("recipe-type").dataset.meal = meal.meal_type;
  byId("recipe-title").textContent = recipeTitle(meal);
  byId("recipe-panel").classList.toggle("recipe-without-content", !meal.recipe);
  byId("recipe-unavailable").hidden = Boolean(meal.recipe);
  byId("recipe-content").hidden = !meal.recipe;
  byId("photo-slot").hidden = !meal.recipe;
  const ingredients = byId("ingredients");
  ingredients.replaceChildren();
  if (!meal.recipe) {
    recipeDetails.clear();
    clearPhoto();
    setMessage(byId("photo-status"), "");
    return;
  }
  const ingredientRows = Array.isArray(meal.recipe.recipe_ingredients) ? meal.recipe.recipe_ingredients : [];
  let hasEstimate = false;
  for (const row of ingredientRows) {
    const item = document.createElement("li");
    const name = typeof row.ingredient?.ingredient_name === "string" ? row.ingredient.ingredient_name : "";
    item.append(ingredientLabel(row, name));
    const preview = pantryNote(row.pantry_preview, name);
    if (preview) {
      hasEstimate = true;
      item.append(preview);
      if (row.pantry_preview.status === "short" && row.pantry_preview.can_request_swap === true &&
          validId(meal.recipe.id) && validId(row.id)) {
        item.append(makeSwapControl(meal, row));
      }
    } else if (row.substitute || row.from_pantry === true) {
      const note = document.createElement("span");
      note.className = "ingredient-note";
      note.textContent = row.substitute ? `Substitute: ${row.substitute}` : "In your pantry";
      item.append(note);
    }
    ingredients.append(item);
  }
  byId("pantry-estimate").hidden = !hasEstimate;
  recipeDetails.render(meal);
  renderPhoto(meal);
}

function ingredientLabel({ quantity, unit }, name) {
  const egg = eggName(quantity, unit, name);
  const words = egg ? `${quantity} ${egg}` : [quantity, unit, name].filter((part) => part != null && part !== "").join(" ");
  return words || "Ingredient";
}

function eggName(quantity, unit, name) {
  if (quantity == null || quantity === "" || !/^eggs?$/i.test(name.trim()) || !eggCountUnits.has(String(unit).trim().toLowerCase())) {
    return null;
  }
  return Number(quantity) === 1 ? "egg" : "eggs";
}

function pantryNote(preview, name) {
  if (!preview || !["covered", "short", "check_amount"].includes(preview.status)) return null;
  const note = document.createElement("span");
  note.className = "pantry-note";
  note.dataset.state = preview.status;
  const label = document.createElement("strong");
  if (preview.status === "covered") {
    label.textContent = "Covered";
  } else if (preview.status === "check_amount") {
    label.textContent = "Check amount";
  } else {
    const quantity = String(preview.missing_quantity ?? "").replace(/(\.\d*?[1-9])0+$|\.0+$/, "$1");
    const unit = preview.missing_unit;
    const egg = eggName(quantity, unit, name);
    const needed = egg ? `${quantity} more ${egg}` : [quantity, unit, "more", name].filter(Boolean).join(" ");
    label.textContent = `Need ${needed}`;
  }
  note.append(label);
  if (Array.isArray(preview.earlier_meals)) {
    const earlier = mealOrder.filter((type) => preview.earlier_meals.includes(type)).join(" and ");
    if (earlier && preview.status === "short") note.append(` · Stock already counted for ${earlier}.`);
    if (earlier && preview.status === "check_amount") note.append(` · ${earlier[0].toUpperCase() + earlier.slice(1)} may use some of this stock.`);
  }
  return note;
}

function clearIngredientSwaps() {
  for (const task of ingredientSwaps.values()) task.controller?.abort();
  ingredientSwaps.clear();
}

function makeSwapControl(meal, row) {
  const key = JSON.stringify([currentPlan.id, mealIdFor(meal), meal.recipe.id, row.id]);
  const control = document.createElement("div");
  control.className = "swap-control";
  control.dataset.swapKey = key;
  const button = document.createElement("button");
  button.className = "swap-button";
  button.type = "button";
  const message = document.createElement("p");
  message.className = "swap-message";
  message.setAttribute("role", "status");
  control.append(button, message);
  button.addEventListener("click", () => findIngredientSwap(meal.recipe.id, row.id, control));
  paintSwapControl(control);
  return control;
}

function paintSwapControl(control) {
  const task = ingredientSwaps.get(control.dataset.swapKey);
  const button = control.querySelector("button");
  const message = control.querySelector("p");
  const canRetry = task?.status === "timed_out" || task?.status === "error";
  button.disabled = needsReview() || task?.status === "loading";
  button.hidden = task?.status === "suggested" || task?.status === "no_suggestion";
  button.textContent = canRetry ? "Try again" : "Find a swap";
  message.dataset.state = task?.status ?? "idle";
  message.textContent = task?.status === "suggested" ? `AI swap idea: ${task.suggestion}` : swapMessages[task?.status] ?? "";
}

async function findIngredientSwap(recipeId, ingredientId, control) {
  const key = control.dataset.swapKey;
  const previous = ingredientSwaps.get(key);
  if (!session || needsReview() || (previous && previous.status !== "error" && previous.status !== "timed_out")) return;

  const task = { status: "loading", controller: new AbortController() };
  ingredientSwaps.set(key, task);
  paintSwapControl(control);
  const path = `/api/v1/recipes/${recipeId}/ingredients/${ingredientId}/swap_suggestion`;
  let result;
  try {
    const { data } = await request(path, { method: "POST", signal: task.controller.signal, timeout: swapTimeout });
    if (data?.status === "suggested" && typeof data.suggestion === "string" && data.suggestion.trim()) {
      result = { status: "suggested", suggestion: data.suggestion.trim() };
    } else if (data?.status === "no_suggestion") {
      result = { status: "no_suggestion" };
    } else {
      result = { status: "error" };
    }
  } catch (error) {
    if (error.code === "allergy_review_required" && ingredientSwaps.get(key) === task) {
      onAllergyStatus("unanswered");
      return;
    }
    const timedOut = error.name === "TimeoutError" || (error instanceof ApiError && error.status === 504);
    result = { status: timedOut ? "timed_out" : "error" };
  }
  if (ingredientSwaps.get(key) !== task) return;
  ingredientSwaps.set(key, result);
  const visible = Array.from(byId("ingredients").querySelectorAll(".swap-control")).find((row) => row.dataset.swapKey === key);
  if (visible) paintSwapControl(visible);
}

function photoFor(recipe) {
  const photo = recipe?.photo;
  if (photo?.status === "ready") {
    return typeof photo.url === "string" ? { status: "ready", url: photo.url } : { status: "failed" };
  }
  if (photo?.status === "pending" || photo?.status === "failed") return { status: photo.status };
  return { status: "unavailable" };
}

function clearPhoto() {
  currentPhoto?.controller.abort();
  if (currentPhoto?.objectUrl) URL.revokeObjectURL(currentPhoto.objectUrl);
  currentPhoto = null;
  photoImage.replaceChildren();
  photoImage.hidden = true;
}

function showPhotoPlaceholder(kind, { announce = true } = {}) {
  const text = photoText[kind] || "";
  photoPlaceholder.hidden = false;
  photoPlaceholder.dataset.state = kind;
  const caption = byId("photo-caption");
  caption.textContent = text;
  caption.hidden = !text;
  if (announce) setMessage(byId("photo-status"), text);
}

function renderPhoto(meal) {
  const photo = photoFor(meal.recipe);
  const key = JSON.stringify([currentPlan.id, selectedMealId, meal.recipe.id, photo.status, photo.url]);
  if (currentPhoto?.key === key) return;
  const previousStatus = currentPhoto?.status;
  clearPhoto();
  const task = { key, status: photo.status, controller: new AbortController(), objectUrl: null };
  currentPhoto = task;
  if (photo.status === "ready") {
    showPhotoPlaceholder("pending", { announce: false });
    if (previousStatus !== "pending") photoPlaceholder.dataset.state = "downloading";
    loadPhoto(meal.recipe, photo.url, task);
  } else {
    showPhotoPlaceholder(photo.status);
  }
}

async function loadPhoto(recipe, path, task) {
  const auth = session;
  const signal = task.controller.signal;
  const expectedPath = `/api/v1/recipes/${recipe.id}/photo`;
  if (path === expectedPath) {
    for (let attempt = 0; attempt < 2 && !signal.aborted; attempt += 1) {
      let objectUrl;
      try {
        const response = await fetch(new URL(path, apiOrigin), {
          headers: { Authorization: `Bearer ${auth.token}` },
          cache: "no-store",
          redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(9000)]),
        });
        if (!response.ok) throw new ApiError(response.status);
        const blob = await response.blob();
        if (!blob.type.startsWith("image/")) throw new Error("Unexpected photo content type");
        objectUrl = URL.createObjectURL(blob);
        const image = new Image();
        image.alt = `AI-generated photo of ${recipe.title || "this meal"}`;
        image.src = objectUrl;
        await image.decode();
        if (signal.aborted || currentPhoto !== task || session !== auth) {
          URL.revokeObjectURL(objectUrl);
          return;
        }
        task.objectUrl = objectUrl;
        const label = document.createElement("span");
        label.className = "photo-label";
        label.setAttribute("aria-hidden", "true");
        label.textContent = "AI-generated";
        photoImage.replaceChildren(image, label);
        photoImage.hidden = false;
        photoPlaceholder.hidden = true;
        setMessage(byId("photo-status"), "Meal photo ready");
        return;
      } catch {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        if (attempt === 0 && !signal.aborted) await new Promise((resolve) => setTimeout(resolve, 650));
      }
    }
  }
  if (!signal.aborted && currentPhoto === task && session === auth) showPhotoPlaceholder("failed");
}

function stopPhotoPolling() {
  if (!photoPolling) return;
  clearTimeout(photoPolling.timer);
  photoPolling.controller.abort();
  photoPolling = null;
}

function hasPendingPhoto(plan) {
  return planMeals(plan).some(({ recipe }) => photoFor(recipe).status === "pending");
}

function startPhotoPolling(immediate = false) {
  stopPhotoPolling();
  if (!session || currentView !== "planner" || document.hidden || !hasPendingPhoto(currentPlan)) return;
  const poll = {
    plan: currentPlan,
    auth: session,
    controller: new AbortController(),
    timer: null,
    deadline: Date.now() + pollDuration,
  };
  photoPolling = poll;
  poll.timer = setTimeout(() => pollPhotos(poll), immediate ? 0 : pollInterval);
}

async function pollPhotos(poll) {
  const signal = poll.controller.signal;
  try {
    const { data } = await request(planPath(poll.auth, poll.plan.id), { auth: poll.auth, signal, timeout: 9000 });
    if (signal.aborted || photoPolling !== poll || poll.plan !== currentPlan) return;
    if (String(data?.data?.id) === String(poll.plan.id)) {
      const photos = new Map(planMeals(data.data).filter(({ recipe }) => recipe).map(({ recipe }) => [String(recipe.id), photoFor(recipe)]));
      for (const { recipe } of planMeals(poll.plan)) {
        if (!recipe) continue;
        const photo = photos.get(String(recipe.id));
        if (photo && photoFor(recipe).status === "pending") recipe.photo = photo;
      }
      const meal = selectedMeal();
      if (meal?.recipe) renderPhoto(meal);
    }
  } catch {
    // Keep the last server status through temporary connectivity failures.
  }
  if (photoPolling !== poll) return;
  if (Date.now() < poll.deadline && hasPendingPhoto(poll.plan)) {
    poll.timer = setTimeout(() => pollPhotos(poll), pollInterval);
  } else {
    stopPhotoPolling();
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopPhotoPolling();
  else startPhotoPolling(true);
});

account.initialize();
if (session) beginSession(session);

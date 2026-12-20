const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { after, before, test } = require("node:test");

const { chromium } = require(process.env.DAYPLATE_PLAYWRIGHT_MODULE || "playwright-core");
const web = "https://dayplate.test";
const api = "https://rails.dayplate.test";
const email = "friend@dayplate.example.test";
const password = "dayplate-browser-fixture";
const token = "test-session-token";
const files = new Map([
  ["/", ["index.html", "text/html"]],
  ["/app.js", ["app.js", "text/javascript"]],
  ["/account.js", ["account.js", "text/javascript"]],
  ["/pantry.js", ["pantry.js", "text/javascript"]],
  ["/recipe-details.js", ["recipe-details.js", "text/javascript"]],
  ["/styles.css", ["styles.css", "text/css"]],
]);

const tinyPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jg2sAAAAASUVORK5CYII=", "base64");
const recipePhotos = new Map([
  [101, { body: tinyPng, contentType: "image/png" }],
  [102, { body: '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="1"><rect width="2" height="1" fill="orange"/></svg>', contentType: "image/svg+xml" }],
  [103, { body: '<svg xmlns="http://www.w3.org/2000/svg" width="3" height="1"><rect width="3" height="1" fill="green"/></svg>', contentType: "image/svg+xml" }],
]);
const ingredient = (id, name, quantity, unit, pantry_preview) => ({
  id, ingredient: { ingredient_name: name }, quantity, unit, pantry_preview,
});
const breakfastSteps = ["Crack two eggs into a cold pan.", "Scramble over low heat until set, about 4 minutes."];
const lunchProse = "Rinse the rice. Simmer it in water until tender.";

function plan(id, { allPhotosPending = false, emptyPantry = false, privateDinner = false } = {}) {
  const short = { status: "short", missing_quantity: "1.0", missing_unit: "pieces", can_request_swap: true };
  return {
    id,
    start_date: "2026-12-02",
    meal_plan_recipes: [
      {
        id: id * 10 + 1,
        meal_type: "breakfast",
        recipe: {
          id: 101, title: "Soft scrambled eggs",
          instructions: breakfastSteps.map((step, index) => `${index + 1}. ${step}`).join("\n"),
          recipe_ingredients: [ingredient(201, "Eggs", "2", "pieces", emptyPantry ? {
            ...short, missing_quantity: "2",
          } : { status: "covered" })],
          photo: { status: "pending" },
        },
      },
      {
        id: id * 10 + 2,
        meal_type: "lunch",
        recipe: {
          id: 102, title: "Egg and rice bowl", instructions: lunchProse,
          recipe_ingredients: [ingredient(202, "Eggs", "1", "pieces", {
            ...short, earlier_meals: emptyPantry ? [] : ["breakfast"],
          })],
          photo: { status: allPhotosPending ? "pending" : "failed" },
        },
      },
      privateDinner ? { id: id * 10 + 3, meal_type: "dinner", recipe: null, recipe_unavailable: true } : {
        id: id * 10 + 3, meal_type: "dinner",
        recipe: {
          id: 103, title: "Legacy dinner", instructions: "1. Serve warm.", recipe_ingredients: [],
          photo: allPhotosPending ? { status: "pending" } : undefined,
        },
      },
    ],
  };
}

const choices = process.env.MEALIABLY_OPTIONS_FIXTURE
  ? JSON.parse(require("node:fs").readFileSync(process.env.MEALIABLY_OPTIONS_FIXTURE, "utf8"))
  : {
  dietary_restrictions: [
    { value: "vegan", label: "Vegan", aliases: [], description: "Excludes animal products." },
    { value: "vegetarian", label: "Vegetarian", aliases: [], description: "No meat or fish." },
  ],
  preferences: [
    { value: "filipino cuisine", label: "Filipino cuisine", aliases: [], description: "Optional." },
    { value: "high protein", label: "High protein", aliases: [], description: "No guarantee." },
  ],
  allergies: [
    { value: "peanut", label: "Peanuts", aliases: ["peanuts"], description: "Includes mani." },
    { value: "fish", label: "Fish", aliases: [], description: "Includes bangus." },
    { value: "seafood", label: "Seafood", aliases: [], description: "Fish and shellfish." },
  ],
};

function fixture({ hostedSignupApproved, allPhotosPending = false } = {}) {
  return {
    confirmed: false, registered: false, emailsCaptured: 0, profileWrites: [], pantryWrites: [], requests: [], unexpected: [],
    failConfirmationDelivery: false, hostedSignupApproved,
    warmupPaths: new Set(),
    profile: { id: 7, onboarding_finished_at: null, allergy_status: "unanswered", health_goal_id: null, dietary_preferences: [], allergies: [], disliked_ingredients: [] },
    pantry: [], plans: [], generations: new Map(), nextPlan: 80, allPhotosPending, readyPhotoIds: new Set(), loseNextGeneration: false, failSwap: false,
  };
}

function cors() {
  return {
    "access-control-allow-origin": web,
    "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "access-control-allow-headers": "authorization, content-type, idempotency-key",
    "access-control-expose-headers": "authorization",
  };
}

async function mockRails(route, state) {
  const request = route.request();
  const method = request.method();
  const pathname = new URL(request.url()).pathname;
  const base = "/api/v1/users/7";
  const planPath = `${base}/meal_plans`;
  const pantryPath = `${base}/pantry_items`;
  const publicPaths = ["/api/v1/signup", "/api/v1/confirmation", "/api/v1/login", "/api/v1/health_goals"];
  const json = (status, payload, headers) => route.fulfill({ status, json: payload, headers: { ...cors(), ...headers } });
  if (method === "OPTIONS") return route.fulfill({ status: 204, headers: cors() });
  state.requests.push([method, pathname]);
  if (!publicPaths.includes(pathname) && await request.headerValue("authorization") !== `Bearer ${token}`) {
    return json(401, { message: "Sign in required." });
  }
  if (method === "POST" && state.warmupPaths.has(pathname)) {
    await state.warmupHold;
    return route.fulfill({ status: 200, contentType: "text/html", body: "<h1>Starting your service</h1>", headers: cors() });
  }
  const body = request.postDataJSON();
  if (pathname === "/api/v1/signup" && method === "POST") {
    assert.deepEqual(body, { registration: { user: {
      first_name: "Jamie", last_name: "Tester", email, password, password_confirmation: password,
    } } });
    if (typeof state.hostedSignupApproved === "boolean") {
      state.registered = state.hostedSignupApproved;
      if (state.registered) state.emailsCaptured++;
      return json(200, { status: {
        code: 200,
        confirmation_delivery: "check_inbox",
        message: "If this address can join Mealiably, check your inbox or request a new link.",
      } });
    }
    state.registered = true;
    if (state.failConfirmationDelivery) return json(200, { status: { code: 200, confirmation_delivery: "retry" } });
    state.emailsCaptured++;
    return json(200, { status: { code: 200, message: "Check your email" } });
  }
  if (pathname === "/api/v1/confirmation" && method === "POST") {
    assert.deepEqual(body, { user: { email } });
    if (state.registered && !state.confirmed && !state.failConfirmationDelivery) state.emailsCaptured++;
    return json(202, { status: "accepted" });
  }
  if (pathname === "/api/v1/login" && method === "POST") {
    assert.deepEqual(body, { user: { email, password } });
    if (!state.confirmed) return json(401, { message: "Confirm your email before signing in." });
    return json(200, { status: { data: { user: { id: 7, email, first_name: "Jamie" } } } }, { authorization: `Bearer ${token}` });
  }
  if (pathname === "/api/v1/logout" && method === "DELETE") return json(200, {});
  if (pathname === "/api/v1/health_goals" && method === "GET") return json(200, [{ id: 4, goal_name: "Eat more vegetables" }]);
  if (pathname === `${base}/energy_profile`) {
    if (method === "DELETE") {
      state.energy = null;
      return route.fulfill({ status: 204, headers: cors() });
    }
    if (method === "PUT") {
      const { eligible, ...values } = body.energy_profile;
      assert.equal(eligible, true);
      state.energy = values;
    }
    return json(200, state.energy
      ? { energy_profile: state.energy, estimated_daily_kcal: state.stale ? null : 2124, status: state.stale ? "needs_review" : "estimated" }
      : { energy_profile: null, estimated_daily_kcal: null, status: "not_set" });
  }
  if (pathname === "/api/v1/food_preferences/options" && method === "GET") {
    return state.optionsFailure ? json(503, {}) : json(200, choices);
  }
  if (pathname === `${base}/user_profile`) {
    if (method === "PATCH") {
      state.profileWrites.push(body.user);
      if (state.markerFailure && body.user.allergy_status === "needs_review") return route.abort("connectionreset");
      if (state.profileError) return json(422, state.profileError);
      if (body.user.allergy_status) state.profile.allergy_status = body.user.allergy_status;
      if (body.user.onboarding_finished) state.profile.onboarding_finished_at = "2026-12-02T08:00:00Z";
      if ("health_goal_id" in body.user) state.profile.health_goal_id = body.user.health_goal_id;
      for (const name of ["dietary_preferences", "allergies", "disliked_ingredients"]) {
        for (const edit of body.user[`${name}_attributes`] || []) {
          const rows = state.profile[name];
          if (edit._destroy) state.profile[name] = rows.filter(row => row.id !== edit.id);
          else if (edit.id) Object.assign(rows.find(row => row.id === edit.id), edit);
          else rows.push({ ...edit, id: Math.max(0, ...rows.map(row => row.id)) + 1 });
        }
      }
    }
    return json(200, state.profile);
  }
  if (pathname === pantryPath && method === "GET") return json(200, state.pantry);
  if (pathname === pantryPath && method === "POST") {
    const values = body.pantry_item;
    state.pantryWrites.push([method, values]);
    const item = { id: 11, ...values, quantity: values.quantity ?? null };
    state.pantry.push(item);
    return json(201, item);
  }
  if (pathname === `${pantryPath}/11` && method === "PATCH") {
    const { clear_quantity, ...values } = body.pantry_item;
    state.pantryWrites.push([method, body.pantry_item]);
    Object.assign(state.pantry[0], values);
    if (clear_quantity) state.pantry[0].quantity = null;
    return json(200, state.pantry[0]);
  }
  if (pathname === `${pantryPath}/11` && method === "DELETE") {
    state.pantryWrites.push([method]);
    state.pantry = [];
    return route.fulfill({ status: 204, headers: cors() });
  }
  if (pathname === `${planPath}/generate` && method === "POST") {
    const key = request.headers()["idempotency-key"];
    assert.match(key, /^[0-9a-f-]{36}$/);
    state.lastGeneration = request.postData();
    if (state.profileError) {
      if (state.loseNextGeneration) return route.abort("connectionreset");
      return json(422, state.profileError);
    }
    if (state.maintenanceError) return json(422, { code: state.maintenanceError, error: "No plan saved." });
    const saved = plan(state.nextPlan++, { emptyPantry: state.pantry.length === 0, allPhotosPending: state.allPhotosPending });
    state.plans.push(saved);
    state.generations.set(key, saved);
    if (state.loseNextGeneration) {
      state.loseNextGeneration = false;
      return route.abort("connectionreset");
    }
    return json(200, saved);
  }
  if (pathname === `${planPath}/generation_status` && method === "GET") {
    if (state.profileError) return json(422, state.profileError);
    const saved = state.generations.get(request.headers()["idempotency-key"]);
    return saved ? json(200, saved) : json(404, { code: "generation_not_found" });
  }
  if (pathname === planPath && method === "GET") return json(200, state.plans);
  if (method === "GET" && pathname.startsWith(`${planPath}/`)) {
    const saved = state.plans.find(({ id }) => pathname === `${planPath}/${id}`);
    if (!saved) return json(404, {});
    const data = structuredClone(saved);
    for (const { recipe } of data.meal_plan_recipes) {
      if (state.readyPhotoIds.has(recipe?.id)) recipe.photo = { status: "ready", url: `/api/v1/recipes/${recipe.id}/photo` };
    }
    return json(200, { data });
  }
  const photoMatch = /^\/api\/v1\/recipes\/(10[123])\/photo$/.exec(pathname);
  if (photoMatch && method === "GET") {
    return route.fulfill({ status: 200, ...recipePhotos.get(Number(photoMatch[1])), headers: cors() });
  }
  if (pathname === "/api/v1/recipes/102/ingredients/202/swap_suggestion" && method === "POST") {
    await state.swapWait;
    if (state.failSwap) return json(504, { status: "timed_out" });
    return json(200, { status: "suggested", suggestion: "Try firm tofu." });
  }
  const detail = /^\/api\/v1\/recipes\/(10[123])$/.exec(pathname);
  if (detail && method === "GET") {
    const id = Number(detail[1]);
    return json(200, { data: { recipe: {
      id, nutrition_available: id !== 102, ingredients: id === 103 ? [] : [{ ingredient_name: "Eggs" }],
      total_calories: 0, total_protein: 0, total_carbs: 0, total_fat: 0,
    } } });
  }
  state.unexpected.push(`${method} ${pathname}`);
  return json(404, { message: "No browser fixture for this request." });
}

let browser;
before(async () => {
  const executablePath = process.env.DAYPLATE_BROWSER_EXECUTABLE;
  browser = await chromium.launch(executablePath ? { executablePath } : {});
});
after(async () => browser?.close());

async function openBrowser(t, state, viewport) {
  const context = await browser.newContext(viewport ? { viewport, hasTouch: true, isMobile: true } : {});
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === api) return mockRails(route, state);
    if (url.origin === web) {
      const target = files.get(url.pathname);
      if (target) {
        const [file, contentType] = target;
        let body = await readFile(path.join(__dirname, "..", file), "utf8");
        if (file === "index.html") body = body.replace(/(<meta name="meal-planner-api" content=")[^"]+/, `$1${api}`);
        return route.fulfill({ status: 200, contentType, body });
      }
      if (url.pathname === "/favicon.ico") return route.fulfill({ status: 404, body: "" });
    }
    state.unexpected.push(route.request().url());
    return route.abort("blockedbyclient");
  });
  t.after(async () => {
    await context.close();
    assert.deepEqual(errors, []);
    assert.deepEqual(state.unexpected, []);
  });
  return page;
}

const shown = (locator) => locator.waitFor({ state: "visible", timeout: 6000 });
const button = (page, name) => page.getByRole("button", { name, exact: true });
const checkbox = (page, name) => page.getByRole("checkbox", { name, exact: true });

async function signIn(page) {
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(password);
  await button(page, "Sign in").click();
}

async function fillSignup(page) {
  await button(page, "Create account").click();
  for (const [field, value] of Object.entries({
    "first-name": "Jamie", "last-name": "Tester", email, password, "password-confirmation": password,
  })) await page.locator(`#signup-${field}`).fill(value);
}

test("optional maintenance estimate is separate from preferences and cleared on logout", { timeout: 30_000 }, async (t) => {
  const state = fixture();
  state.confirmed = true;
  const page = await openBrowser(t, state, { width: 390, height: 844 });
  await page.goto(web);
  await signIn(page);
  await shown(page.locator("#energy-toggle"));
  assert.equal(state.requests.some(([, path]) => path.endsWith("/energy_profile")), false);
  await page.locator("#energy-toggle").click();
  const form = page.locator("#energy-form");
  const profile = { age_years: "25", height_cm: "160", weight_kg: "55", equation_sex: "female", activity_level: "low_active" };
  for (const [name, value] of Object.entries(profile)) {
    const input = form.locator(`[name="${name}"]`);
    await shown(input);
    assert.equal(await input.inputValue(), "");
    if (name.endsWith("_sex") || name.endsWith("_level")) await input.selectOption(value);
    else await input.fill(value);
  }
  await button(page, "Save and estimate").click();
  assert.equal(state.energy, undefined);
  await form.getByRole("checkbox").check();
  await button(page, "Save and estimate").click();
  await shown(page.getByText(/2,124 kcal/));
  assert.deepEqual(state.energy, profile);
  assert.equal(await form.getByRole("checkbox").isChecked(), false);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  assert.equal(await page.evaluate(() => /weight_kg|estimated_daily_kcal/.test(JSON.stringify([sessionStorage, localStorage]))), false);
  await button(page, "Skip for now").click();
  await shown(button(page, "Meal plan"));
  assert.deepEqual(state.profileWrites, [{ onboarding_finished: true }]);
  state.stale = true;
  await page.locator("#setup-nav").click();
  await page.locator("#energy-toggle").click();
  await shown(page.getByText(/Review your measurements/));
  assert.equal(await form.locator("[name=height_cm]").inputValue(), "160");
  await button(page, "Delete measurements").click();
  await button(page, "Confirm deletion").click();
  await shown(page.getByText("Measurements deleted."));
  assert.equal(state.energy, null);
  await form.locator("[name=height_cm]").fill("162");
  await button(page, "Sign out").click();
  await shown(page.locator("#email"));
  assert.equal(await form.locator("[name=height_cm]").inputValue(), "");
});

test("account requests wait for the server and do not mistake a warmup page for success", { timeout: 20_000 }, async (t) => {
  const state = fixture();
  const gate = Promise.withResolvers();
  state.warmupPaths = new Set(["/api/v1/signup", "/api/v1/confirmation", "/api/v1/login"]);
  state.warmupHold = gate.promise;
  const page = await openBrowser(t, state);
  await page.addInitScript(() => {
    window.accountRequestTimeouts = [];
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = (ms) => {
      window.accountRequestTimeouts.push(ms);
      return timeout(ms);
    };
  });
  await page.goto(web);
  await fillSignup(page);
  await button(page, "Create account").click();
  try {
    await shown(page.getByText("Creating your account…", { exact: false }));
  } finally {
    gate.resolve();
  }
  await shown(page.getByText("We couldn’t verify that signup finished.", { exact: false }));
  assert.equal(await page.getByRole("heading", { name: "Check your email" }).isVisible(), false);
  await button(page, "Back to sign in").click();
  await button(page, "Resend confirmation email").click();
  assert.equal(await page.locator("#resend-email").inputValue(), email);
  await button(page, "Send confirmation email").click();
  await shown(page.getByText("We couldn’t verify that a new link was sent.", { exact: false }));
  await button(page, "Back to sign in").click();
  await signIn(page);
  await shown(page.getByText("Could not sign in. Please try again."));
  assert.equal(state.emailsCaptured, 0);
  assert.deepEqual(state.requests, [
    ["POST", "/api/v1/signup"], ["POST", "/api/v1/confirmation"], ["POST", "/api/v1/login"],
  ]);
  assert.deepEqual(await page.evaluate(() => window.accountRequestTimeouts), [90_000, 90_000, 90_000]);
});

test("a saved account can request another link when the first confirmation email fails", { timeout: 20_000 }, async (t) => {
  const state = fixture();
  state.failConfirmationDelivery = true;
  const page = await openBrowser(t, state);
  await page.goto(web);
  await fillSignup(page);
  await button(page, "Create account").click();
  await shown(page.getByText("Your account was created. The confirmation email could not be sent.", { exact: false }));
  assert.equal(state.registered, true);
  assert.equal(state.emailsCaptured, 0);

  await button(page, "Resend confirmation email").click();
  assert.equal(await page.locator("#resend-email").inputValue(), email);
  await button(page, "Send confirmation email").click();
  await shown(page.getByText("Check your inbox and spam folder for a confirmation link."));
  assert.equal(state.emailsCaptured, 0);
  assert.deepEqual(state.requests, [["POST", "/api/v1/signup"], ["POST", "/api/v1/confirmation"]]);
});

test("hosted signup and resend give the same instructions for approved and unapproved addresses", { timeout: 20_000 }, async (t) => {
  for (const approved of [true, false]) {
    const state = fixture({ hostedSignupApproved: approved });
    const page = await openBrowser(t, state);
    await page.goto(web);
    await fillSignup(page);
    await button(page, "Create account").click();
    await shown(page.getByRole("heading", { name: "Check your email" }));
    await shown(page.getByText("If this address can join Mealiably, check your inbox or request a new link.", { exact: true }));
    assert.equal(state.emailsCaptured, Number(approved));

    await button(page, "Resend confirmation email").click();
    assert.equal(await page.locator("#resend-email").inputValue(), email);
    await button(page, "Send confirmation email").click();
    await shown(page.getByText("Check your inbox and spam folder for a confirmation link.", { exact: true }));
  }
});

test("desktop: account, pantry, full day, photo, swap, nutrition and saved recovery", { timeout: 45_000 }, async (t) => {
  const state = fixture();
  const page = await openBrowser(t, state);
  await page.goto(web);
  await fillSignup(page);
  await button(page, "Create account").click();
  await shown(page.getByRole("heading", { name: "Check your email" }));
  assert.equal(state.emailsCaptured, 1);
  await button(page, "Back to sign in").click();
  await signIn(page);
  await shown(page.getByText("Confirm your email before signing in."));
  await button(page, "Resend confirmation email").click();
  await button(page, "Send confirmation email").click();
  await shown(page.getByText("Check your inbox and spam folder for a confirmation link."));
  assert.equal(state.emailsCaptured, 2);
  await page.goto(`${web}/?confirmation=failed`);
  await shown(page.getByText("That confirmation link could not be used", { exact: false }));
  state.confirmed = true;
  await page.goto(`${web}/?confirmation=confirmed`);
  await shown(page.getByText("Your email is confirmed. Sign in to continue."));
  assert.equal(new URL(page.url()).search, "");
  await signIn(page);
  await shown(page.getByRole("heading", { name: "Set up your meal planner" }));
  await page.locator("#setup-goal").selectOption("4");
  await checkbox(page, "Peanuts").check();
  await button(page, "Save preferences").click();
  await shown(page.getByRole("heading", { name: "Your meal plan" }));
  assert.deepEqual(state.profileWrites, [{ onboarding_finished: true, health_goal_id: 4, allergy_status: "listed", allergies_attributes: [{ allergy_name: "peanut" }] }]);
  await page.reload();
  await shown(page.getByRole("heading", { name: "Your meal plan" }));

  await button(page, "Pantry").click();
  await shown(page.getByText("Your pantry is empty", { exact: false }));
  await page.locator("#pantry-name").fill("Eggs");
  await page.locator("#pantry-quantity").fill("0");
  await page.locator("#pantry-unit").fill("pieces");
  await button(page, "Add ingredient").click();
  await shown(page.getByText("Out of stock", { exact: true }));
  assert.equal(state.pantryWrites[0][1].quantity, 0);
  await button(page, "Edit Eggs").click();
  await page.locator("#pantry-unknown").check();
  await page.locator("#pantry-submit").click();
  await shown(page.locator(".pantry-row").getByText("Quantity unknown", { exact: true }));
  assert.equal(state.pantryWrites[1][1].clear_quantity, true);
  assert.equal("quantity" in state.pantryWrites[1][1], false);
  await button(page, "Edit Eggs").click();
  await page.locator("#pantry-unknown").uncheck();
  await page.locator("#pantry-quantity").fill("2");
  await page.locator("#pantry-submit").click();
  await shown(page.getByText("2 pieces", { exact: true }));

  await button(page, "Meal plan").click();
  const generate = button(page, "Generate meal plan");
  await generate.click();
  await shown(page.getByRole("heading", { name: "Soft scrambled eggs" }));
  for (const name of ["Breakfast", "Lunch", "Dinner"]) await shown(button(page, name));
  await shown(page.locator("#photo-caption").getByText("Preparing your meal photo…"));
  assert.deepEqual(await page.locator("#instructions ol li").allTextContents(), breakfastSteps);
  await shown(page.getByText("Covered", { exact: true }));
  await shown(page.getByText("0 kcal", { exact: true }));
  assert.equal(state.requests.filter(([, url]) => url.endsWith("swap_suggestion")).length, 0);
  state.readyPhotoIds.add(101);
  const photo = page.getByRole("img", { name: "AI-generated photo of Soft scrambled eggs" });
  await shown(photo);
  assert.equal(await photo.evaluate((image) => image.naturalWidth), 1);

  await button(page, "Lunch").click();
  await shown(page.getByText("Need 1 more egg", { exact: true }));
  await shown(page.getByText("Stock already counted for breakfast.", { exact: false }));
  await shown(page.locator("#instructions").getByText(lunchProse));
  assert.equal(await page.locator("#instructions ol").count(), 0);
  await shown(page.getByText("Nutrition unavailable", { exact: true }));
  await shown(page.locator("#photo-caption").getByText("Meal photo unavailable"));
  await page.getByText("AI-generated", { exact: true }).waitFor({ state: "hidden" });
  state.failSwap = true;
  const waitingSwap = Promise.withResolvers();
  state.swapWait = waitingSwap.promise;
  await button(page, "Find a swap").click();
  await shown(page.getByText("Looking for an ingredient swap… This can take up to a minute."));
  assert.equal(await button(page, "Find a swap").isDisabled(), true);
  await button(page, "Dinner").click();
  await shown(page.getByText("No ingredients recorded", { exact: true }));
  await shown(page.locator("#photo-placeholder"));
  await page.getByText("AI-generated", { exact: true }).waitFor({ state: "hidden" });
  assert.equal(await page.locator(".nutrition-values").count(), 0);
  waitingSwap.resolve();
  await button(page, "Lunch").click();
  await shown(page.getByText("This swap took too long. You can try again."));
  await shown(page.locator("#instructions").getByText(lunchProse));
  state.failSwap = false;
  await button(page, "Try again").click();
  await shown(page.getByText("AI swap idea: Try firm tofu."));

  state.loseNextGeneration = true;
  await generate.click();
  await shown(button(page, "Check Saved Plans"));
  assert.equal(await generate.isDisabled(), true);
  state.plans.push(plan(82));
  await page.reload();
  await shown(button(page, "Check Saved Plans"));
  assert.equal(await generate.isDisabled(), true);
  await button(page, "Check Saved Plans").click();
  await shown(page.getByText("Open the recovered meal plan to continue."));
  const saved = page.locator("#saved-list button");
  assert.equal(await saved.count(), 3);
  await saved.first().click();
  await shown(page.getByRole("heading", { name: "Soft scrambled eggs" }));
  assert.equal(await generate.isDisabled(), true);
  await button(page, "Check Saved Plans").click();
  await saved.filter({ hasText: "Recovered plan" }).click();
  await shown(page.getByRole("heading", { name: "Soft scrambled eggs" }));
  assert.equal(await generate.isEnabled(), true);
  assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem("dayplate.selection")).planId), 81);
  assert.equal(state.requests.filter(([, url]) => url.endsWith("/generate")).length, 2);
  assert.equal(state.pantry[0].quantity, 2);

  await button(page, "Pantry").click();
  await button(page, "Remove Eggs").click();
  await button(page, "Keep ingredient").click();
  assert.equal(state.pantry.length, 1);
  await button(page, "Remove Eggs").click();
  await button(page, "Yes, remove").click();
  await shown(page.getByText("Your pantry is empty", { exact: false }));
  assert.equal(state.pantry.length, 0);
});

test("unsupported preferences show the field on Generate and save without losing edits", async (t) => {
  const state = fixture();
  state.confirmed = true;
  state.profile.onboarding_finished_at = "2026-12-02T08:00:00Z";
  state.profile.allergy_status = "listed";
  state.profile.allergies = [{ id: 7, allergy_name: null }, { id: 8, allergy_name: "Fish" }];
  state.profileError = { code: "unsupported_food_profile", error: "An allergy is not supported. Review Allergies in Settings." };
  const page = await openBrowser(t, state, { width: 390, height: 844 });
  await page.goto(web);
  await signIn(page);
  const generate = button(page, "Generate meal plan");
  await generate.click();
  await shown(page.locator("#planner-status").filter({ hasText: /allergy is not supported/i }));
  assert.equal(await generate.isEnabled(), true);
  assert.equal(await button(page, "Check Saved Plans").isVisible(), false);
  state.loseNextGeneration = true;
  await page.getByRole("checkbox", { name: /maintenance estimate/ }).check();
  await generate.click();
  await button(page, "Check Saved Plans").click();
  await shown(page.locator("#saved-status").filter({ hasText: /allergy is not supported/i }));
  assert.equal(state.requests.filter(([, url]) => url.endsWith("/generate")).length, 2);
  await button(page, "Settings").click();
  await checkbox(page, "Peanuts").check();
  await button(page, "Save preferences").click();
  await shown(page.getByText(/Review the unrecognized allergy/i));
  assert.equal(state.profileWrites.length, 0);
  await checkbox(page, "Saved: Unnamed entry").uncheck();
  await checkbox(page, "Confirm allergy review").check();
  await button(page, "Save preferences").click();
  await shown(page.getByText(/allergy is not supported/i).filter({ visible: true }));
  assert.equal(await checkbox(page, "Peanuts").isChecked(), true);
  const changes = state.profileWrites.at(-1).allergies_attributes;
  assert.equal(changes.length, 2);
  assert.ok(changes.some(edit => edit.id === 7 && edit._destroy));
  assert.ok(changes.some(edit => edit.allergy_name === "peanut"));
  state.profileError = null;
  await button(page, "Save preferences").click();
  await shown(page.getByText("Preferences saved."));
});

async function openPreferences(t, state, viewport) {
  state.confirmed = true;
  state.profile.onboarding_finished_at = "2026-12-02T08:00:00Z";
  const page = await openBrowser(t, state, viewport);
  await page.goto(web);
  await signIn(page);
  await shown(button(page, "Generate meal plan"));
  await button(page, "Settings").click();
  return page;
}

test("preferences preserve legacy IDs and aliases until explicitly removed", async (t) => {
  const state = fixture();
  state.profile.allergy_status = "listed";
  state.profile.allergies = [{ id: 41, allergy_name: "Peanuts" }, { id: 52, allergy_name: "Fish" }];
  state.profile.dietary_preferences = [{ id: 15, pref_name: "Legacy diet" }];
  const page = await openPreferences(t, state);
  await shown(checkbox(page, "Peanuts"));
  assert.equal(await checkbox(page, "Peanuts").isChecked(), true);
  assert.equal(await checkbox(page, "No known allergies").isDisabled(), true);
  assert.equal(await checkbox(page, "Saved: Legacy diet").isChecked(), true);
  await page.locator("#setup-dislikes").fill("Ampalaya");
  await button(page, "Save preferences").click();
  await shown(page.getByText("Preferences saved."));
  assert.equal(state.profileWrites[0].allergies_attributes, undefined);
  assert.equal(state.profileWrites[0].dietary_preferences_attributes, undefined);
  assert.deepEqual(state.profileWrites[0].disliked_ingredients_attributes, [{ ingredient_name: "Ampalaya" }]);
  await checkbox(page, "Saved: Legacy diet").uncheck();
  await checkbox(page, "Vegan").check();
  assert.equal(await checkbox(page, "No dietary restrictions").isDisabled(), true);
  await checkbox(page, "Filipino cuisine").check();
  await checkbox(page, "Fish").uncheck();
  await button(page, "Save preferences").click();
  await shown(page.getByText("Confirm your allergy review before saving."));
  assert.equal(state.profileWrites.length, 1);
  await checkbox(page, "Confirm allergy review").check();
  await button(page, "Save preferences").click();
  await shown(page.getByText("Preferences saved."));
  assert.deepEqual(state.profile.allergies, [{ id: 41, allergy_name: "Peanuts" }]);
  assert.deepEqual(state.profile.dietary_preferences.map(item => item.pref_name).sort(), ["filipino cuisine", "vegan"]);
});

test("food choices unavailable never become an empty replacement list", async (t) => {
  const state = fixture();
  state.profile.allergy_status = "listed";
  state.profile.allergies = [{ id: 9, allergy_name: "Fish" }];
  state.optionsFailure = true;
  const page = await openPreferences(t, state);
  await shown(page.getByText(/could not load food choices/i));
  assert.equal(await button(page, "Save preferences").isVisible(), false);
  assert.deepEqual(state.profileWrites, []);
  state.optionsFailure = false;
  await page.locator("#setup-retry").click();
  await shown(checkbox(page, "Fish"));
  assert.equal(await checkbox(page, "Fish").isChecked(), true);
});

test("a failed allergy edit never re-enables the previous profile on navigation or refresh", async (t) => {
  const state = fixture();
  state.profile.allergy_status = "none";
  state.profileError = { code: "allergy_review_required", error: "Review and confirm your allergy choices in Settings." };
  state.plans.push(plan(70, { emptyPantry: true }));
  const page = await openPreferences(t, state);
  await checkbox(page, "No known allergies").uncheck();
  await checkbox(page, "Fish").check();
  await button(page, "Save preferences").click();
  await shown(page.locator("#setup-status").filter({ hasText: /review and confirm/i }));
  await button(page, "Saved plans").click();
  await shown(page.locator("#allergy-notice").filter({ hasText: /not saved/i }));
  await page.locator("#saved-list button").first().click();
  await shown(button(page, "Find a swap").first());
  assert.equal(await button(page, "Find a swap").first().isDisabled(), true);
  await page.reload();
  await shown(page.locator("#allergy-notice").filter({ hasText: /not saved/i }));
  assert.equal(await button(page, "Generate meal plan").isDisabled(), true);
  assert.equal(state.requests.some(([, url]) => /generate$|swap_suggestion$/.test(url)), false);
});

for (const failed of [false, true]) {
  test(`phone: unlisted allergy blocks generation after reload when update ${failed ? "fails" : "succeeds"}`, async (t) => {
    const state = fixture();
    state.profile.allergy_status = "none";
    state.markerFailure = failed;
    const page = await openPreferences(t, state, { width: 390, height: 844 });
    await shown(checkbox(page, "No known allergies"));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    await checkbox(page, "No known allergies").uncheck();
    await checkbox(page, "My allergy is not listed").check();
    await shown(page.locator("#setup-allergy-notice").filter({ hasText: failed ? /could not confirm your allergy update/i : /your unlisted allergy is not covered/i }));
    assert.deepEqual(state.profileWrites, [{ allergy_status: "needs_review" }]);
    assert.equal(state.profile.allergy_status, failed ? "none" : "needs_review");
    await page.reload();
    await shown(page.locator("#allergy-notice").filter({ hasText: failed ? /not saved/i : /unlisted allergy/i }));
    assert.equal(await button(page, "Generate meal plan").isDisabled(), true);
    assert.equal(state.requests.some(([, path]) => path.endsWith("/generate")), false);
    if (failed) return;
    await button(page, "Settings").click();
    await checkbox(page, "My allergy is not listed").uncheck();
    await checkbox(page, "Fish").check();
    await checkbox(page, "Confirm allergy review").check();
    await button(page, "Save preferences").click();
    await shown(page.getByText("Preferences saved."));
    assert.equal(state.profileWrites.at(-1).resolve_allergy_review, true);
    assert.equal(state.profile.allergy_status, "listed");
    await button(page, "Meal plan").click();
    assert.equal(await button(page, "Generate meal plan").isEnabled(), true);
  });
}

test("maintenance consent is explicit for one day only", { timeout: 30_000 }, async (t) => {
  const state = fixture();
  state.profile.allergy_status = "none";
  state.confirmed = true;
  state.profile.onboarding_finished_at = "2026-12-02T08:00:00Z";
  const page = await openBrowser(t, state, { width: 390, height: 844 });
  await page.goto(web);
  await signIn(page);
  const generate = button(page, "Generate meal plan");
  await shown(generate);
  const consent = page.getByRole("checkbox", { name: /maintenance estimate/ });
  assert.equal(await consent.count(), 1);
  assert.equal(await consent.isChecked(), false);
  for (const [code, message] of [["maintenance_unavailable", /review your daily calorie estimate/i], ["maintenance_not_met", /couldn’t match/i]]) {
    state.maintenanceError = code;
    await consent.check();
    await generate.click();
    await shown(page.getByText(message));
    assert.deepEqual(JSON.parse(state.lastGeneration), { full_day_maintenance: true });
    assert.equal(await consent.isChecked(), false);
    assert.equal(await generate.isEnabled(), true);
  }
  state.maintenanceError = null;
  await generate.click();
  await shown(button(page, "Dinner"));
  assert.equal(state.lastGeneration, null);
  await consent.check();
  await button(page, "Sign out").click();
  await shown(page.locator("#email"));
  assert.equal(await page.locator("#full-day-maintenance").isChecked(), false);
});

test("all three meals show distinct labeled photos and reopen from Saved Plans", { timeout: 30_000 }, async (t) => {
  const state = fixture({ allPhotosPending: true });
  state.profile.allergy_status = "none";
  state.confirmed = true;
  state.profile.onboarding_finished_at = "2026-12-02T08:00:00Z";
  const page = await openBrowser(t, state, { width: 390, height: 844 });
  await page.goto(web);
  await signIn(page);
  await button(page, "Generate meal plan").click();

  const meals = [
    { name: "Breakfast", title: "Soft scrambled eggs", recipeId: 101, width: 1 },
    { name: "Lunch", title: "Egg and rice bowl", recipeId: 102, width: 2 },
    { name: "Dinner", title: "Legacy dinner", recipeId: 103, width: 3 },
  ];
  const label = page.getByText("AI-generated", { exact: true });
  for (const { name } of meals) {
    await button(page, name).click();
    await shown(page.locator("#photo-caption").getByText("Preparing your meal photo…"));
    await label.waitFor({ state: "hidden" });
  }

  async function checkPhoto({ name, title, width }) {
    await button(page, name).click();
    await shown(page.getByRole("heading", { name: title, exact: true }));
    const photo = page.getByRole("img", { name: `AI-generated photo of ${title}`, exact: true });
    await shown(photo);
    await shown(label);
    const photoAccessibility = await page.locator("#photo-image").ariaSnapshot();
    assert.equal(photoAccessibility.match(/AI-generated/g)?.length, 1, "The photo disclosure is announced once");
    assert.equal(await photo.evaluate((image) => image.naturalWidth), width);
    const [photoBox, labelBox] = await Promise.all([photo.boundingBox(), label.boundingBox()]);
    assert.ok(photoBox && labelBox);
    assert.ok(labelBox.x >= photoBox.x && labelBox.y >= photoBox.y);
    assert.ok(labelBox.x + labelBox.width <= photoBox.x + photoBox.width);
    assert.ok(labelBox.y + labelBox.height <= photoBox.y + photoBox.height);
  }

  for (const meal of meals) {
    state.readyPhotoIds.add(meal.recipeId);
    await checkPhoto(meal);
  }

  await button(page, "Saved plans").click();
  const requestsBeforeReopening = state.requests.length;
  await page.locator("#saved-list").getByRole("button").click();
  for (const meal of meals) await checkPhoto(meal);
  assert.ok(state.requests.slice(requestsBeforeReopening).some(([method, pathname]) => method === "GET" && pathname.endsWith("/meal_plans/80")));
  assert.equal(state.requests.filter(([method, pathname]) => method === "POST" && pathname.endsWith("/generate")).length, 1);
});

test("phone: remember skip, plan with an empty pantry, and retain a private recipe slot", { timeout: 30_000 }, async (t) => {
  const state = fixture();
  state.confirmed = true;
  state.plans.push(plan(70, { privateDinner: true, emptyPantry: true }));
  const page = await openBrowser(t, state, { width: 390, height: 844 });
  await page.goto(web);
  await signIn(page);
  await button(page, "Skip for now").click();
  await shown(page.getByRole("heading", { name: "Your meal plan" }));
  assert.deepEqual(state.profileWrites, [{ onboarding_finished: true }]);
  await button(page, "Sign out").click();
  await signIn(page);
  await shown(page.getByRole("heading", { name: "Your meal plan" }));
  await button(page, "Pantry").click();
  await shown(page.getByText("Your pantry is empty", { exact: false }));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await button(page, "Meal plan").click();
  assert.equal(await button(page, "Generate meal plan").isDisabled(), true);
  await button(page, "Settings").click();
  await checkbox(page, "No known allergies").check();
  await button(page, "Save preferences").click();
  await shown(page.getByText("Preferences saved."));
  assert.equal(state.profile.allergy_status, "none");
  await button(page, "Meal plan").click();
  await button(page, "Generate meal plan").click();
  await shown(button(page, "Dinner"));
  await shown(page.getByText("Need 2 more eggs", { exact: true }));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await button(page, "Saved plans").click();
  const legacy = page.locator("#saved-list button").filter({ hasText: "Recipe unavailable" });
  await legacy.click();
  await button(page, "Dinner").click();
  await shown(page.getByText("This meal’s recipe is unavailable."));
  assert.equal(await page.locator("#recipe-content").isHidden(), true);
  assert.equal(state.requests.filter(([, url]) => url === "/api/v1/recipes/103").length, 0);
});

import assert from "node:assert/strict";
import test from "node:test";
import { createRecipeDetails } from "../recipe-details.js";

class Element {
  constructor(tagName) {
    this.tagName = tagName;
    this.children = [];
    this.content = "";
    this.dataset = {};
  }

  get textContent() {
    return this.content + this.children.map(child => child.textContent).join("");
  }

  set textContent(content) {
    this.content = content;
    this.children = [];
  }

  append(...children) {
    this.children.push(...children);
  }

  replaceChildren(...children) {
    this.content = "";
    this.children = children;
  }

  setAttribute() {}
}

function fixture(request = () => new Promise(() => {})) {
  globalThis.document = { createElement: tag => new Element(tag) };
  const instructions = new Element("div");
  const nutrition = new Element("section");
  const elements = { instructions, "recipe-nutrition": nutrition };
  let session = { user: { id: 1 }, token: "example" };
  const details = createRecipeDetails({
    request,
    byId: id => elements[id],
    setMessage: (element, text) => { element.textContent = text; },
    getSession: () => session,
  });
  return { ...details, instructions, nutrition, signOut() { session = null; } };
}

function meal(id, instructions = "Cook for ten minutes.") {
  return { recipe: { id, instructions } };
}

function reply(id, attributes) {
  return { data: { data: { recipe: { id, ingredients: [{ ingredient_name: "rice" }], ...attributes } } } };
}

test("canonical steps render as a semantic list and legacy prose preserves line breaks", () => {
  const view = fixture();
  view.render(meal(1, "1. Wash the rice.\r\n2. Simmer it for ten minutes."));
  assert.equal(view.instructions.children[0].tagName, "ol");
  assert.deepEqual(
    view.instructions.children[0].children.map(step => [step.tagName, step.textContent]),
    [["li", "Wash the rice."], ["li", "Simmer it for ten minutes."]],
  );

  const legacy = "Wash the rice.\nSimmer it.\n3. Serve.";
  view.render(meal(2, legacy));
  assert.equal(view.instructions.children.length, 0);
  assert.equal(view.instructions.textContent, legacy);
  view.clear();
});

test("missing measurements, an empty recipe, and measured zeros display differently", async () => {
  const replies = new Map([
    ["/api/v1/recipes/1", reply(1, { nutrition_available: false })],
    ["/api/v1/recipes/2", reply(2, { ingredients: [], nutrition_available: true })],
    ["/api/v1/recipes/3", reply(3, {
      nutrition_available: true, total_calories: 0, total_protein: 0, total_carbs: 2.25, total_fat: 0,
    })],
  ]);
  const view = fixture(async path => replies.get(path));

  const first = view.render(meal(1));
  assert.match(view.nutrition.textContent, /Loading nutrition/);
  await first;
  assert.match(view.nutrition.textContent, /Nutrition unavailable/);
  await view.render(meal(2));
  assert.match(view.nutrition.textContent, /No ingredients recorded/);
  await view.render(meal(3));
  assert.doesNotMatch(view.nutrition.textContent, /Loading nutrition/);
  const values = view.nutrition.children.find(child => child.tagName === "dl");
  assert.deepEqual(
    values.children.map(cell => cell.children.map(node => node.textContent)),
    [["Calories", "0 kcal"], ["Protein", "0 g"], ["Carbs", "2.25 g"], ["Fat", "0 g"]],
  );
});

test("only the active recipe can update the nutrition panel and unavailable slots clear it", async () => {
  const reads = [];
  const view = fixture((path, options) => new Promise(resolve => reads.push({ path, ...options, resolve })));
  const first = view.render(meal(1));
  const second = view.render(meal(2));
  assert.equal(reads[0].signal.aborted, true);
  assert.equal(reads[1].auth.token, "example");

  reads[0].resolve(reply(1, { ingredients: [] }));
  await first;
  assert.match(view.nutrition.textContent, /Loading nutrition/);
  view.render({ recipe_unavailable: true });
  assert.equal(reads[1].signal.aborted, true);
  reads[1].resolve(reply(2, { ingredients: [] }));
  await second;
  assert.equal(view.nutrition.textContent, "");
  assert.equal(view.nutrition.hidden, true);
});

test("an API error is distinct and signing out discards a late reply", async () => {
  let resolveNutrition;
  const view = fixture(path => path.endsWith("/1")
    ? Promise.reject(new Error("Untrusted error text"))
    : new Promise(resolve => { resolveNutrition = resolve; }));
  await view.render(meal(1));
  assert.match(view.nutrition.textContent, /Couldn.t load nutrition/);
  assert.doesNotMatch(view.nutrition.textContent, /Untrusted/);
  const pending = view.render(meal(2));
  view.signOut();
  view.clear();
  resolveNutrition(reply(2, { ingredients: [] }));
  await pending;
  assert.equal(view.nutrition.textContent, "");
});

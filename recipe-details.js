const nutrients = [
  ["total_calories", "Calories", "kcal"],
  ["total_protein", "Protein", "g"],
  ["total_carbs", "Carbs", "g"],
  ["total_fat", "Fat", "g"],
];

function instructionSteps(text) {
  const steps = [];
  for (const [index, line] of text.split(/\r\n|\r|\n/).entries()) {
    const prefix = `${index + 1}. `;
    if (!line.startsWith(prefix)) return null;
    const step = line.slice(prefix.length);
    if (!step || step !== step.trim()) return null;
    steps.push(step);
  }
  return steps;
}

function displayInstructions(container, instructions) {
  if (typeof instructions !== "string" || !instructions.trim()) {
    container.textContent = "Instructions unavailable.";
    return;
  }

  const steps = instructionSteps(instructions);
  if (!steps) {
    container.textContent = instructions;
    return;
  }

  const list = document.createElement("ol");
  list.className = "cooking-steps";
  for (const step of steps) {
    const item = document.createElement("li");
    item.textContent = step;
    list.append(item);
  }
  container.replaceChildren(list);
}

function nutritionList(recipe) {
  const values = document.createElement("dl");
  values.className = "nutrition-values";
  for (const [key, label, unit] of nutrients) {
    const item = document.createElement("div");
    const term = document.createElement("dt");
    const value = document.createElement("dd");
    term.textContent = label;
    value.textContent = `${recipe[key]} ${unit}`;
    item.append(term, value);
    values.append(item);
  }
  return values;
}

export function createRecipeDetails({ request, byId, setMessage, getSession }) {
  const instructions = byId("instructions");
  const nutrition = byId("recipe-nutrition");
  let pending = null;

  function clear() {
    pending?.abort();
    pending = null;
    instructions.replaceChildren();
    nutrition.replaceChildren();
    nutrition.hidden = true;
  }

  async function render(meal) {
    clear();
    const recipe = meal?.recipe;
    if (!recipe || meal.recipe_unavailable === true) return;

    displayInstructions(instructions, recipe.instructions);
    const auth = getSession();
    const recipeId = String(recipe.id);
    if (!auth || !/^[1-9][0-9]*$/.test(recipeId)) return;

    const title = document.createElement("h3");
    title.textContent = "Nutrition";
    const status = document.createElement("p");
    status.className = "message";
    status.setAttribute("role", "status");
    nutrition.replaceChildren(title, status);
    nutrition.hidden = false;
    setMessage(status, "Loading nutrition…");

    const controller = new AbortController();
    pending = controller;
    const isCurrent = () => pending === controller && getSession() === auth;

    try {
      const { data } = await request(`/api/v1/recipes/${recipeId}`, { auth, signal: controller.signal });
      if (!isCurrent()) return;
      const details = data?.data?.recipe;
      if (String(details?.id) !== recipeId || !Array.isArray(details.ingredients)) {
        throw new Error("Unexpected recipe response");
      }
      if (details.ingredients.length === 0) {
        setMessage(status, "No ingredients recorded");
      } else if (details.nutrition_available === true &&
          nutrients.every(([key]) => Number.isFinite(details[key]) && details[key] >= 0)) {
        nutrition.replaceChildren(title, nutritionList(details));
      } else {
        setMessage(status, "Nutrition unavailable");
      }
    } catch {
      if (isCurrent()) setMessage(status, "Couldn’t load nutrition. Open this meal again to retry.", true);
    } finally {
      if (pending === controller) pending = null;
    }
  }

  return { render, clear };
}

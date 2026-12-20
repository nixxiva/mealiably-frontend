const pantryIdPattern = /^[1-9][0-9]*$/;
const amountPattern = /^(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/;

function pantryItem(data) {
  if (!pantryIdPattern.test(String(data?.id))) throw new Error("Missing pantry item ID");
  const amount = data.quantity == null || data.quantity === "" ? null : Number(data.quantity);
  return {
    id: String(data.id),
    name: data.name ?? data.ingredient?.ingredient_name ?? "Unnamed ingredient",
    unit: typeof data.unit === "string" ? data.unit : "",
    quantity: Number.isFinite(amount) && amount >= 0 ? amount : null,
  };
}

function itemValues(fields, editing) {
  const name = fields.name.value.trim();
  if (!name) throw new Error("Enter an ingredient name.");

  const values = { name, unit: fields.unit.value.trim() };
  const raw = fields.unknown.checked ? "" : fields.quantity.value.trim();
  if (!raw) {
    if (editing && editing.quantity !== null) values.clear_quantity = true;
    return values;
  }

  const amount = Number(raw);
  const significand = raw.split(/[eE]/, 1)[0];
  if (!amountPattern.test(raw) || !Number.isFinite(amount) || (amount === 0 && /[1-9]/.test(significand))) {
    throw new Error("Enter zero or a positive number for the amount.");
  }
  values.quantity = amount;
  return values;
}

function control(label, callback, className = "text-button") {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.textContent = label;
  button.addEventListener("click", callback);
  return button;
}

export function createPantryUI({ request, byId, setMessage, getSession, onPantryChanged }) {
  const container = byId("pantry-content");
  container.innerHTML = `
    <p id="pantry-status" class="message" role="status" aria-live="polite"></p>
    <button id="pantry-retry" class="button" type="button" hidden>Reload pantry</button>
    <div id="pantry-panels" hidden>
      <form id="pantry-form" class="subpage-panel pantry-panel" aria-labelledby="pantry-form-heading">
        <h2 id="pantry-form-heading">Add ingredient</h2>
        <div class="pantry-fields">
          <label class="field">Ingredient <input id="pantry-name" name="name" required></label>
          <label class="field">Amount <input id="pantry-quantity" name="quantity" type="number" min="0" step="any" inputmode="decimal" aria-describedby="pantry-amount-help"></label>
          <label class="field">Unit <input id="pantry-unit" name="unit" placeholder="e.g. pieces, g, or cups"></label>
        </div>
        <label class="pantry-unknown"><input id="pantry-unknown" name="unknown" type="checkbox"> Quantity unknown</label>
        <p id="pantry-amount-help" class="message">Leave the amount blank if you haven’t counted it. Enter 0 for out of stock.</p>
        <p id="pantry-form-error" class="message" role="status" aria-live="polite"></p>
        <div class="form-actions">
          <button id="pantry-submit" class="button primary" type="submit">Add ingredient</button>
          <button id="pantry-cancel" class="text-button" type="button" hidden>Cancel edit</button>
        </div>
      </form>
      <section class="subpage-panel pantry-panel" aria-labelledby="pantry-list-heading">
        <h2 id="pantry-list-heading">Your ingredients</h2>
        <p id="pantry-empty" class="message">Your pantry is empty. You can still generate a meal plan.</p>
        <ul id="pantry-list" class="pantry-list"></ul>
      </section>
    </div>`;

  const status = byId("pantry-status");
  const retry = byId("pantry-retry");
  const panels = byId("pantry-panels");
  const form = byId("pantry-form");
  const formError = byId("pantry-form-error");
  const heading = byId("pantry-form-heading");
  const submit = byId("pantry-submit");
  const cancel = byId("pantry-cancel");
  const list = byId("pantry-list");
  const empty = byId("pantry-empty");
  const fields = {
    name: byId("pantry-name"),
    quantity: byId("pantry-quantity"),
    unit: byId("pantry-unit"),
    unknown: byId("pantry-unknown"),
  };
  let state = null;
  let editing = null;
  let removing = null;

  function isCurrent(active) {
    return state === active && active.auth === getSession();
  }

  function setFormState(item = null) {
    editing = item;
    heading.textContent = item ? "Edit ingredient" : "Add ingredient";
    submit.textContent = item ? "Save changes" : "Add ingredient";
    cancel.hidden = !item;
    fields.name.value = item?.name ?? "";
    fields.quantity.value = item?.quantity ?? "";
    fields.unit.value = item?.unit ?? "";
    fields.unknown.checked = Boolean(item && item.quantity === null);
    setMessage(formError, "");
    updateFormControls();
  }

  function updateFormControls() {
    const busy = Boolean(state?.writing);
    const locked = busy || Boolean(state?.needsReload);
    const pendingRemoval = removing !== null;
    fields.name.disabled = locked;
    fields.unit.disabled = locked;
    fields.unknown.disabled = locked;
    fields.quantity.disabled = locked || fields.unknown.checked;
    submit.disabled = locked || pendingRemoval;
    cancel.disabled = locked;
    form.setAttribute("aria-busy", String(busy));
  }

  function renderItems() {
    const locked = state.writing || state.needsReload;
    empty.hidden = state.items.length > 0;
    list.replaceChildren(...state.items.map((item) => {
      const row = document.createElement("li");
      row.className = "pantry-row";
      const details = document.createElement("div");
      const name = document.createElement("strong");
      const amount = document.createElement("p");
      amount.className = "pantry-amount";
      name.textContent = item.name;
      amount.textContent = item.quantity === null ? "Quantity unknown"
        : item.quantity === 0 ? "Out of stock"
          : [item.quantity, item.unit].filter(Boolean).join(" ");
      details.append(name, amount);

      const actions = document.createElement("div");
      actions.className = "pantry-row-actions";
      if (removing === item.id) {
        const prompt = document.createElement("p");
        prompt.className = "pantry-remove-confirm";
        prompt.textContent = `Remove ${item.name} from your pantry?`;
        const confirm = control("Yes, remove", () => write("DELETE", item.id), "button");
        const keep = control("Keep ingredient", () => {
          removing = null;
          updateFormControls();
          renderItems();
          list.querySelector(`[data-remove-for="${item.id}"]`)?.focus();
        });
        confirm.dataset.confirmRemoval = item.id;
        confirm.disabled = keep.disabled = locked;
        actions.append(prompt, confirm, keep);
      } else {
        const edit = control("Edit", () => {
          setFormState(item);
          fields.name.focus();
        });
        const remove = control("Remove", () => {
          removing = item.id;
          updateFormControls();
          renderItems();
          list.querySelector(`[data-confirm-removal="${item.id}"]`)?.focus();
        });
        edit.setAttribute("aria-label", `Edit ${item.name}`);
        remove.setAttribute("aria-label", `Remove ${item.name}`);
        remove.dataset.removeFor = item.id;
        edit.disabled = remove.disabled = locked || removing !== null;
        actions.append(edit, remove);
      }
      row.append(details, actions);
      return row;
    }));
  }

  function reset() {
    state?.controller.abort();
    state = null;
    removing = null;
    setFormState();
    list.replaceChildren();
    panels.hidden = true;
    retry.hidden = true;
    setMessage(status, "");
  }

  async function open(auth) {
    if (!auth || auth !== getSession() || !pantryIdPattern.test(String(auth.user?.id))) return;
    if (state?.auth === auth && state.writing) return;
    reset();
    const active = { auth, controller: new AbortController(), items: [], writing: false, needsReload: false,
      path: `/api/v1/users/${auth.user.id}/pantry_items` };
    state = active;
    setMessage(status, "Loading your pantry…");
    try {
      const { data } = await request(active.path, { auth, signal: active.controller.signal });
      if (!isCurrent(active)) return;
      if (!Array.isArray(data)) throw new Error("Unexpected pantry response");
      active.items = data.map(pantryItem);
      renderItems();
      panels.hidden = false;
      setMessage(status, "");
    } catch {
      if (!isCurrent(active)) return;
      retry.hidden = false;
      setMessage(status, "Could not load your pantry. Try again.", true);
    }
  }

  async function write(method, id, values) {
    const active = state;
    if (!active || !isCurrent(active) || active.writing || active.needsReload || (id && !pantryIdPattern.test(id))) return;
    const deleting = method === "DELETE";
    active.writing = true;
    updateFormControls();
    renderItems();
    setMessage(status, deleting ? "Removing ingredient…" : "Saving ingredient…");
    setMessage(formError, "");
    try {
      const { data } = await request(id ? `${active.path}/${id}` : active.path, {
        auth: active.auth,
        method,
        signal: active.controller.signal,
        ...(values && { body: { pantry_item: values } }),
      });
      if (!isCurrent(active)) return;

      if (deleting) {
        active.items = active.items.filter((item) => item.id !== id);
        removing = null;
        if (editing?.id === id) setFormState();
        setMessage(status, "Ingredient removed.");
      } else {
        const saved = pantryItem(data);
        if (id && saved.id !== id) throw new Error("Unexpected pantry item ID");
        active.items = active.items.some((item) => item.id === saved.id)
          ? active.items.map((item) => item.id === saved.id ? saved : item)
          : [...active.items, saved];
        if (values.clear_quantity && saved.quantity !== null) {
          setMessage(status, "The amount was kept. This pantry does not support clearing it yet.", true);
        } else {
          setFormState();
          setMessage(status, id ? "Ingredient updated." : "Ingredient added.");
        }
      }
      onPantryChanged(active.auth);
    } catch (error) {
      if (!isCurrent(active)) return;
      active.needsReload = deleting || error.status !== 422;
      const message = deleting ? "Could not confirm removal. Reload the pantry before trying again."
        : error.status === 422 ? "Could not save this ingredient. Check its name, amount, and unit."
          : "Could not confirm that the ingredient was saved. Reload the pantry before trying again.";
      setMessage(status, "");
      setMessage(deleting ? status : formError, message, true);
      retry.hidden = !active.needsReload;
    } finally {
      if (isCurrent(active)) {
        active.writing = false;
        updateFormControls();
        renderItems();
      }
    }
  }

  retry.addEventListener("click", () => open(getSession()));
  fields.unknown.addEventListener("change", updateFormControls);
  cancel.addEventListener("click", () => setFormState());
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const id = editing?.id;
    try {
      write(id ? "PATCH" : "POST", id, itemValues(fields, editing));
    } catch (error) {
      setMessage(formError, error.message, true);
    }
  });

  return { open, reset };
}

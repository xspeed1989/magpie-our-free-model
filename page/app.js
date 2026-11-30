// 设置页：读插件自己的选项，写回去。所有字段都在 settings.mjs 里校验，
// 这里只负责取值、显示和保存。
(async () => {
  await magpie.ready;

  const switches = [...document.querySelectorAll("[data-switch]")];
  const fields = [...document.querySelectorAll("[data-field]")];
  const status = document.getElementById("status");
  const save = document.getElementById("save");
  let current = {};

  const say = (text, tone = "") => {
    status.textContent = text;
    status.dataset.tone = tone;
  };

  const fill = (options) => {
    current = options ?? {};
    for (const box of switches) box.checked = current[box.dataset.switch] !== false;
    for (const field of fields) field.value = current[field.dataset.field] ?? "";
  };

  const gather = () => {
    const next = { ...current };
    for (const box of switches) next[box.dataset.switch] = box.checked;
    for (const field of fields) {
      const name = field.dataset.field;
      const value = field.value.trim();
      if (value === "") delete next[name];
      else next[name] = field.type === "number" ? Number(value) : value;
    }
    return next;
  };

  for (const box of [...switches, ...fields]) {
    box.addEventListener("input", () => {
      save.disabled = false;
      say("");
    });
  }

  save.addEventListener("click", async () => {
    save.disabled = true;
    try {
      const written = await magpie.options.set(gather());
      fill(written);
      say("已保存", "good");
    } catch (error) {
      save.disabled = false;
      say(`没保存：${error?.message ?? error}`, "bad");
    }
  });

  try {
    fill(await magpie.options.get());
  } catch (error) {
    say(`读不到本插件的选项：${error?.message ?? error}`, "bad");
  }
  save.disabled = true;
})();

import fs from "fs";
import path from "path";
import YAML from "yaml";
import { walk } from "./util";
import { stringifyTarget } from "./types";
import { validatePinio } from "./pinio";

const OUTPUT_FOLDER = "output";

const manufacturers = YAML.parse(
  await fs.promises.readFile("manufacturers.yaml", "utf8")
);

let targetIndex = [] as any[];

await fs.promises.rm(OUTPUT_FOLDER, { recursive: true }).catch(() => {});
await fs.promises.mkdir(OUTPUT_FOLDER, { recursive: true }).catch(() => {});

for await (const f of walk("targets")) {
  const target = YAML.parse(await fs.promises.readFile(f, "utf8"));

  validatePinio(target);

  if (target.sdcard?.sdio || target.sdio_ports?.length) {
    const ports = target.sdio_ports || [];
    if (target.mcu !== "stm32h743" || ports.length > 2 ||
        ![1, 2].includes(target.sdcard?.sdio) ||
        target.sdcard.port !== undefined || target.sdcard.nss !== undefined ||
        !ports.some((port: any) => port.index === target.sdcard.sdio) ||
        new Set(ports.map((port: any) => port.index)).size !== ports.length) {
      throw new Error(`invalid SDIO port selection on target ${target.name}`);
    }
    const gpio = YAML.parse(await fs.promises.readFile(path.join("mcu", target.mcu, "gpio.yaml"), "utf8"));
    const signals = ["clk", "cmd", "d0", "d1", "d2", "d3"];
    for (const port of ports) {
      if (![1, 2].includes(port.index)) {
        throw new Error(`invalid SDIO port index on target ${target.name}`);
      }
      if (new Set(signals.map(signal => port[signal])).size !== signals.length) {
        throw new Error(`duplicate SDIO pins on target ${target.name}`);
      }
      for (const signal of signals) {
        if (!gpio[port[signal]]?.some((af: any) =>
          af.tag.type === "sdio" && af.tag.index === port.index && af.tag.func === signal)) {
          throw new Error(`invalid SDIO ${signal} pin on target ${target.name}`);
        }
      }
    }
  }

  // Firmware serves DShot on the first eight output slots only.
  if ((target.outputs || []).slice(8).some((output: any) => output.caps.includes("dshot"))) {
    throw new Error(`dshot output beyond slot 8 on target ${target.name}`);
  }

  if (!target.manufacturer) {
    throw new Error(`manufacturer missing from target ${target.name}`);
  }
  if (!manufacturers[target.manufacturer]) {
    throw new Error(
      `invalid manufacturer ${target.manufacturer} on target ${target.name}`
    );
  }

  console.log(`processing ${target.manufacturer} / ${target.name}...`);

  const targetFile = `${target.manufacturer}-${target.name}`.toLowerCase();
  const vehicles = target.vehicles || ["multi"];
  targetIndex.push({
    name: target.name,
    target: targetFile,
    manufacturer: target.manufacturer,
    mcu: target.mcu,
    vehicles,
  });

  for (const alias of target.alias || []) {
    const parts = alias.split("-", 2);

    const manufacturer = parts[0].toUpperCase();
    if (!manufacturer) {
      throw new Error(`manufacturer missing from alias ${alias}`);
    }
    if (!manufacturers[manufacturer]) {
      throw new Error(`invalid manufacturer ${manufacturer} on alias ${alias}`);
    }

    const name = parts[1];
    if (!name) {
      throw new Error(`name missing from alias ${alias}`);
    }

    targetIndex.push({
      name: name,
      target: targetFile,
      manufacturer: manufacturer,
      mcu: target.mcu,
      vehicles,
    });
  }

  await fs.promises.writeFile(
    path.join(OUTPUT_FOLDER, path.basename(f)),
    stringifyTarget(target)
  );
}

targetIndex.sort((a, b) => a.name.localeCompare(b.name));

await fs.promises.writeFile(
  path.join(OUTPUT_FOLDER, "_index.json"),
  JSON.stringify({
    manufacturers,
    targets: targetIndex,
  })
);

let targetIni = "";
for (const target of targetIndex) {
  const mgfr = target.manufacturer.toLowerCase();
  const targetEnv = `${mgfr}-${target.name}`;
  const targetName = target.target;
  for (const vehicle of target.vehicles) {
    targetIni += `\n[env:${vehicle}-${targetEnv}]\n`;
    targetIni += `extends = ${vehicle}-${target.mcu}\n`;
    targetIni += `custom_target_name = ${targetName}\n`;
    targetIni += `custom_base_env = ${vehicle}-${target.mcu}\n`;
  }
}

await fs.promises.writeFile(path.join(OUTPUT_FOLDER, "_index.ini"), targetIni);

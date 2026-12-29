import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Accordion, SegmentedTabs, Select } from "../src/ui";

describe("Murmur controls", () => {
  it("keeps the selected value available to FormData", () => {
    const html = renderToStaticMarkup(
      <Select aria-label="排序" name="sort" defaultValue="added">
        <option value="title">名称</option>
        <option value="added">入库</option>
      </Select>,
    );
    expect(html).toContain('role="combobox"');
    expect(html).toContain('name="sort" value="added"');
    expect(html).toMatch(/aria-selected="true"[^>]*>入库<b>✓/);
    expect(html).not.toContain("<select");
  });

  it("positions the slider on the selected appearance", () => {
    const html = renderToStaticMarkup(
      <SegmentedTabs items={["深色", "浅色"]} label="外观" value="浅色" onChange={() => {}} />,
    );
    expect(html).toContain("translateX(100%)");
    expect(html).toContain('aria-pressed="true">浅色');
  });

  it("keeps collapsed fields out of the tab sequence", () => {
    const html = renderToStaticMarkup(<Accordion title="连接"><input /></Accordion>);
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("inert");
  });
});

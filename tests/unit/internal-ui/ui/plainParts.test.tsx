/**
 * @jest-environment jsdom
 */
// internal-ui code-generation Step 16: the copied shadcn/ui parts that have no behaviour of their
// own: native roles, the 44 x 44 minimum classes, `data-slot` names and the local `cn`.
import "@testing-library/jest-dom";
import { render, screen } from "@testing-library/react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardTitle } from "@/components/ui/card";
import { cn } from "@/components/ui/cn";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";

describe("cn", () => {
  it("joins classes and drops empty ones", () => {
    expect(cn("a", false, null, undefined, " ", "b")).toBe("a b");
    expect(cn()).toBe("");
  });
});

describe("Button", () => {
  it("is a button of at least 44 x 44 px that does not submit by default", () => {
    render(<Button>Save</Button>);
    const button = screen.getByRole("button", { name: "Save" });
    expect(button).toHaveAttribute("type", "button");
    expect(button).toHaveClass("min-h-11", "min-w-11");
    expect(button).toHaveAttribute("data-slot", "button");
  });

  it("submits when asked and keeps the caller's class last", () => {
    render(
      <Button type="submit" className="extra">
        Go
      </Button>,
    );
    const button = screen.getByRole("button", { name: "Go" });
    expect(button).toHaveAttribute("type", "submit");
    expect(button.className.endsWith("extra")).toBe(true);
  });

  it.each([
    ["primary", "bg-primary"],
    ["secondary", "border-border-input"],
    ["destructive", "bg-destructive"],
    ["link", "underline"],
  ] as const)("draws the %s variant", (variant, cls) => {
    render(<Button variant={variant}>V</Button>);
    expect(screen.getByRole("button")).toHaveClass(cls);
  });

  it("can be disabled", () => {
    render(<Button disabled>Off</Button>);
    expect(screen.getByRole("button")).toBeDisabled();
  });
});

describe("Badge", () => {
  it("is neutral by default and shows its text", () => {
    render(<Badge>Live</Badge>);
    expect(screen.getByText("Live")).toHaveClass("border-border-input");
    expect(screen.getByText("Live")).toHaveAttribute("data-slot", "badge");
  });

  it.each([
    ["positive", "border-primary"],
    ["danger", "border-destructive"],
  ] as const)("draws the %s tone", (tone, cls) => {
    render(<Badge tone={tone}>T</Badge>);
    expect(screen.getByText("T")).toHaveClass(cls);
  });
});

describe("form parts", () => {
  it("labels an input that is 44 px tall and never autocompletes", () => {
    render(
      <>
        <Label htmlFor="n">Name</Label>
        <Input id="n" />
      </>,
    );
    const input = screen.getByLabelText("Name");
    expect(input).toHaveClass("min-h-11");
    expect(input).toHaveAttribute("autocomplete", "off");
    expect(input).toHaveAttribute("data-slot", "input");
  });

  it("marks an invalid textarea", () => {
    render(<Textarea aria-label="Reason" aria-invalid="true" />);
    const area = screen.getByRole("textbox", { name: "Reason" });
    expect(area).toHaveAttribute("aria-invalid", "true");
    expect(area).toHaveAttribute("data-slot", "textarea");
  });
});

describe("Card", () => {
  it("draws a heading and content", () => {
    render(
      <Card data-testid="card">
        <CardTitle>Rules</CardTitle>
        <CardContent>Body</CardContent>
      </Card>,
    );
    expect(screen.getByRole("heading", { level: 2, name: "Rules" })).toBeInTheDocument();
    expect(screen.getByTestId("card")).toHaveAttribute("data-slot", "card");
    expect(screen.getByText("Body")).toHaveAttribute("data-slot", "card-content");
  });
});

describe("Table", () => {
  it("is a named table in a focusable scrolling region with column headers", () => {
    render(
      <Table>
        <TableCaption>Checks</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>Check</TableHead>
            <TableHead scope="row">Row</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow>
            <TableCell>LOS-01</TableCell>
          </TableRow>
        </TableBody>
      </Table>,
    );
    const table = screen.getByRole("table", { name: "Checks" });
    expect(table.parentElement).toHaveAttribute("tabindex", "0");
    expect(table.parentElement).toHaveClass("overflow-x-auto");
    expect(screen.getByRole("columnheader", { name: "Check" })).toHaveAttribute("scope", "col");
    expect(screen.getByText("Row")).toHaveAttribute("scope", "row");
    expect(screen.getByRole("cell", { name: "LOS-01" })).toHaveAttribute("data-slot", "table-cell");
  });
});

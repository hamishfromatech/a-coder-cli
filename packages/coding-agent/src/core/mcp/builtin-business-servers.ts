/**
 * Built-in catalogue entries for the business MCP servers vendored from
 * hamishfromatech/business-mcp-servers at commit 7f282f5f0a0ee020933e14e05c2167c4498ae87e.
 *
 * These are catalogue-only (`seed: false`): a fresh install never writes 49
 * stdio entries into settings, and nothing runs until the user adds one from
 * App integrations. Each is a standalone Python FastMCP app launched with the
 * bundled Python 3.12 through uv; no separate Python install is required.
 *
 * The vendored directory list and this file are kept in sync by
 * test/mcp-business-servers.test.ts.
 */

import { homedir } from "node:os";
import { join } from "node:path";
import type { McpAppCatalogEntry } from "./builtin-app-servers.ts";
import type { McpServerConfig } from "./types.ts";

export const BUSINESS_MCP_COMMIT = "7f282f5f0a0ee020933e14e05c2167c4498ae87e";

/** Staged on first launch by the desktop (or set explicitly for a CLI install). */
export function businessMcpRoot(): string {
	return (
		process.env.A_CODER_BUSINESS_MCP_DIR?.trim() || join(homedir(), ".a-coder", "cli", "lib", "business-mcp-servers")
	);
}

/** uv run --with-requirements ... python3 .../server.py, in the server's own
 *  directory so its JSON state lands beside it. Windows uses cmd /c and
 *  `python`, matching the npx() helper for the app catalogue. */
function launch(name: string): Pick<McpServerConfig, "commandOrUrl" | "args" | "cwd"> {
	const dir = join(businessMcpRoot(), name);
	const python = process.platform === "win32" ? "python" : "python3";
	const args = ["run", "--with-requirements", join(dir, "requirements.txt"), python, join(dir, "server.py")];
	return process.platform === "win32"
		? { commandOrUrl: "cmd", args: ["/c", "uv", ...args], cwd: dir }
		: { commandOrUrl: "uv", args, cwd: dir };
}

const ENTRIES: McpAppCatalogEntry[] = [
	{
		id: "business-affiliate-marketing",
		name: "affiliate-marketing",
		title: "Affiliate Marketing Tracker",
		description:
			"A FastMCP server for tracking affiliate marketing performance across networks, affiliates, tracking links, clicks, conversions, commissions, and payouts.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/affiliate-marketing",
		seed: false,
		category: "business",
		config: { name: "affiliate-marketing", transport: "stdio", ...launch("affiliate-marketing") },
	},
	{
		id: "business-benefits-management",
		name: "benefits-management",
		title: "Benefits Management",
		description: "A FastMCP server for benefits management.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/benefits-management",
		seed: false,
		category: "business",
		config: { name: "benefits-management", transport: "stdio", ...launch("benefits-management") },
	},
	{
		id: "business-bi-dashboard",
		name: "bi-dashboard",
		title: "Business Intelligence Dashboard",
		description:
			"A FastMCP server that provides a comprehensive Business Intelligence dashboard with cross-server KPI aggregation, real-time analytics, dashboard visualizations, and report generation.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/bi-dashboard",
		seed: false,
		category: "business",
		config: { name: "bi-dashboard", transport: "stdio", ...launch("bi-dashboard") },
	},
	{
		id: "business-business-analytics",
		name: "business-analytics",
		title: "Business Analytics",
		description:
			"A FastMCP server that aggregates cross-server business KPIs from the JSON data files used by the other business MCP servers (invoices, expenses, time, support, CRM).",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/business-analytics",
		seed: false,
		category: "business",
		config: { name: "business-analytics", transport: "stdio", ...launch("business-analytics") },
	},
	{
		id: "business-business-search",
		name: "business-search",
		title: "Business Search",
		description:
			"A cross-server search hub. It indexes the JSON data files of the other business MCP servers in this repository — CRM leads, invoices, support tickets, notes, OKRs, kanban tasks.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/business-search",
		seed: false,
		category: "business",
		config: { name: "business-search", transport: "stdio", ...launch("business-search") },
	},
	{
		id: "business-change-management",
		name: "change-management",
		title: "Change Management",
		description: "Change Management MCP server.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/change-management",
		seed: false,
		category: "business",
		config: { name: "change-management", transport: "stdio", ...launch("change-management") },
	},
	{
		id: "business-code-reviewer",
		name: "code-reviewer",
		title: "Code Reviewer",
		description:
			"A FastMCP server for managing code reviews, tracking issues, and maintaining code quality standards.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/code-reviewer",
		seed: false,
		category: "business",
		config: { name: "code-reviewer", transport: "stdio", ...launch("code-reviewer") },
	},
	{
		id: "business-competitor-intel",
		name: "competitor-intel",
		title: "Competitor Intelligence Tracker",
		description: "A FastMCP server for competitor tracking, pricing, new products, launches, and market alerts.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/competitor-intel",
		seed: false,
		category: "business",
		config: { name: "competitor-intel", transport: "stdio", ...launch("competitor-intel") },
	},
	{
		id: "business-compliance-risk-tracker",
		name: "compliance-risk-tracker",
		title: "Compliance and Risk Tracker",
		description:
			"A FastMCP server for corporate governance: regulatory deadlines, compliance certifications, audit requirements, and risk registers.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/compliance-risk-tracker",
		seed: false,
		category: "business",
		config: { name: "compliance-risk-tracker", transport: "stdio", ...launch("compliance-risk-tracker") },
	},
	{
		id: "business-contact-book",
		name: "contact-book",
		title: "Contact Book",
		description: "A FastMCP server for managing contacts with add, search, update, and delete operations.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/contact-book",
		seed: false,
		category: "business",
		config: { name: "contact-book", transport: "stdio", ...launch("contact-book") },
	},
	{
		id: "business-contract-manager",
		name: "contract-manager",
		title: "Contract Manager",
		description:
			"A FastMCP server for contract lifecycle management — agreements, renewal notice deadlines, expiry, and contractual obligations.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/contract-manager",
		seed: false,
		category: "business",
		config: { name: "contract-manager", transport: "stdio", ...launch("contract-manager") },
	},
	{
		id: "business-crm",
		name: "crm",
		title: "CRM",
		description: "A FastMCP server for customer relationship management with leads, deals, and interactions.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/crm",
		seed: false,
		category: "business",
		config: { name: "crm", transport: "stdio", ...launch("crm") },
	},
	{
		id: "business-design-audit",
		name: "design-audit",
		title: "Design Audit",
		description:
			"A FastMCP server for auditing web designs, tracking UI/UX issues, managing design systems, and accessibility compliance.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/design-audit",
		seed: false,
		category: "business",
		config: { name: "design-audit", transport: "stdio", ...launch("design-audit") },
	},
	{
		id: "business-document-wiki",
		name: "document-wiki",
		title: "Document Wiki",
		description: "A FastMCP server for managing wiki documents and a knowledge base with bi-directional linking.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/document-wiki",
		seed: false,
		category: "business",
		config: { name: "document-wiki", transport: "stdio", ...launch("document-wiki") },
	},
	{
		id: "business-email-marketing",
		name: "email-marketing",
		title: "Email Marketing Campaign Manager",
		description:
			"A FastMCP server for email marketing campaigns, template management, A/B testing, recipient lists, scheduling, and performance analytics.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/email-marketing",
		seed: false,
		category: "business",
		config: { name: "email-marketing", transport: "stdio", ...launch("email-marketing") },
	},
	{
		id: "business-employee-directory",
		name: "employee-directory",
		title: "Employee Directory",
		description:
			"A FastMCP server for managing employees with roles, departments, positions, employment types, onboarding/offboarding, and org charts.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/employee-directory",
		seed: false,
		category: "business",
		config: { name: "employee-directory", transport: "stdio", ...launch("employee-directory") },
	},
	{
		id: "business-expense-reimbursement",
		name: "expense-reimbursement",
		title: "Expense Reimbursement",
		description: "A FastMCP server for expense reimbursement.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/expense-reimbursement",
		seed: false,
		category: "business",
		config: { name: "expense-reimbursement", transport: "stdio", ...launch("expense-reimbursement") },
	},
	{
		id: "business-expense-tracker",
		name: "expense-tracker",
		title: "Expense Tracker",
		description: "A FastMCP server for tracking expenses, budgets, and financial goals.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/expense-tracker",
		seed: false,
		category: "business",
		config: { name: "expense-tracker", transport: "stdio", ...launch("expense-tracker") },
	},
	{
		id: "business-facilities-manager",
		name: "facilities-manager",
		title: "Facilities Manager",
		description:
			"A FastMCP server for facilities operations: maintenance requests, work orders, space management, and recurring maintenance schedules.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/facilities-manager",
		seed: false,
		category: "business",
		config: { name: "facilities-manager", transport: "stdio", ...launch("facilities-manager") },
	},
	{
		id: "business-file-organizer",
		name: "file-organizer",
		title: "File Organizer",
		description: "A FastMCP server for organizing, categorizing, and managing files.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/file-organizer",
		seed: false,
		category: "business",
		config: { name: "file-organizer", transport: "stdio", ...launch("file-organizer") },
	},
	{
		id: "business-habit-tracker",
		name: "habit-tracker",
		title: "Habit Tracker",
		description: "A FastMCP server for tracking daily habits, streaks, and progress.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/habit-tracker",
		seed: false,
		category: "business",
		config: { name: "habit-tracker", transport: "stdio", ...launch("habit-tracker") },
	},
	{
		id: "business-incident-manager",
		name: "incident-manager",
		title: "Incident Manager",
		description:
			"A FastMCP server for IT incident ticket management with priority, escalation, SLA tracking, and status transitions.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/incident-manager",
		seed: false,
		category: "business",
		config: { name: "incident-manager", transport: "stdio", ...launch("incident-manager") },
	},
	{
		id: "business-inventory-manager",
		name: "inventory-manager",
		title: "Inventory Manager",
		description: "A FastMCP server for managing inventory, stock, and product tracking.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/inventory-manager",
		seed: false,
		category: "business",
		config: { name: "inventory-manager", transport: "stdio", ...launch("inventory-manager") },
	},
	{
		id: "business-invoice-manager",
		name: "invoice-manager",
		title: "Invoice Manager",
		description:
			"A FastMCP server for clients, invoices, payments, recurring billing, and accounts-receivable aging — the cash-flow backbone of a small business.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/invoice-manager",
		seed: false,
		category: "business",
		config: { name: "invoice-manager", transport: "stdio", ...launch("invoice-manager") },
	},
	{
		id: "business-it-asset-manager",
		name: "it-asset-manager",
		title: "IT Asset Manager",
		description:
			"A FastMCP server for tracking IT assets, device lifecycle, procurement, and asset inventory management with low-stock alerts.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/it-asset-manager",
		seed: false,
		category: "business",
		config: { name: "it-asset-manager", transport: "stdio", ...launch("it-asset-manager") },
	},
	{
		id: "business-it-service-desk",
		name: "it-service-desk",
		title: "IT Service Desk",
		description: "A FastMCP server for it service desk.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/it-service-desk",
		seed: false,
		category: "business",
		config: { name: "it-service-desk", transport: "stdio", ...launch("it-service-desk") },
	},
	{
		id: "business-journal",
		name: "journal",
		title: "Journal",
		description: "A FastMCP server for managing personal journal entries and reflections.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/journal",
		seed: false,
		category: "business",
		config: { name: "journal", transport: "stdio", ...launch("journal") },
	},
	{
		id: "business-market-research",
		name: "market-research",
		title: "Market Research & Customer Feedback",
		description:
			"A FastMCP server for market research and customer feedback management. Track surveys, questions, responses, NPS scores, feedback categories, and generate analytics.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/market-research",
		seed: false,
		category: "business",
		config: { name: "market-research", transport: "stdio", ...launch("market-research") },
	},
	{
		id: "business-mcp-gatekeeper",
		name: "mcp-gatekeeper",
		title: "MCP Gatekeeper",
		description:
			"A FastMCP server for identity-aware MCP middleware, OAuth enforcement, access auditing, and secure MCP routing.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/mcp-gatekeeper",
		seed: false,
		category: "business",
		config: { name: "mcp-gatekeeper", transport: "stdio", ...launch("mcp-gatekeeper") },
	},
	{
		id: "business-mcp-security-scanner",
		name: "mcp-security-scanner",
		title: "MCP Security Scanner",
		description:
			"A FastMCP server for CVE detection, tool-poisoning identification, vulnerability tracking, and security alert generation.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/mcp-security-scanner",
		seed: false,
		category: "business",
		config: { name: "mcp-security-scanner", transport: "stdio", ...launch("mcp-security-scanner") },
	},
	{
		id: "business-mcp-supplychain",
		name: "mcp-supplychain",
		title: "MCP Supply Chain Guard",
		description:
			"A FastMCP server for repo verification, signature verification, registry integrity checks, typosquatting detection, and package signing.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/mcp-supplychain",
		seed: false,
		category: "business",
		config: { name: "mcp-supplychain", transport: "stdio", ...launch("mcp-supplychain") },
	},
	{
		id: "business-meeting-notes",
		name: "meeting-notes",
		title: "Meeting Notes",
		description: "A FastMCP server for managing meetings, agendas, notes, and action items.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/meeting-notes",
		seed: false,
		category: "business",
		config: { name: "meeting-notes", transport: "stdio", ...launch("meeting-notes") },
	},
	{
		id: "business-notes-ideas",
		name: "notes-ideas",
		title: "Notes & Ideas",
		description: "A FastMCP server for capturing and organizing notes and ideas.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/notes-ideas",
		seed: false,
		category: "business",
		config: { name: "notes-ideas", transport: "stdio", ...launch("notes-ideas") },
	},
	{
		id: "business-okr-tracker",
		name: "okr-tracker",
		title: "OKR Tracker",
		description: "A FastMCP server for objectives, key results, check-ins, and progress rollups.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/okr-tracker",
		seed: false,
		category: "business",
		config: { name: "okr-tracker", transport: "stdio", ...launch("okr-tracker") },
	},
	{
		id: "business-password-vault",
		name: "password-vault",
		title: "Password Vault",
		description: "A FastMCP server for securely storing and managing credentials.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/password-vault",
		seed: false,
		category: "business",
		config: { name: "password-vault", transport: "stdio", ...launch("password-vault") },
	},
	{
		id: "business-project-budget-tracker",
		name: "project-budget-tracker",
		title: "Project Budget Tracker",
		description: "A FastMCP server for project budget tracker.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/project-budget-tracker",
		seed: false,
		category: "business",
		config: { name: "project-budget-tracker", transport: "stdio", ...launch("project-budget-tracker") },
	},
	{
		id: "business-project-manager",
		name: "project-manager",
		title: "Project Manager",
		description: "A FastMCP server for managing projects, tasks, milestones, and team members.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/project-manager",
		seed: false,
		category: "business",
		config: { name: "project-manager", transport: "stdio", ...launch("project-manager") },
	},
	{
		id: "business-referral-program",
		name: "referral-program",
		title: "Referral Program",
		description: "Referral Program MCP server.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/referral-program",
		seed: false,
		category: "business",
		config: { name: "referral-program", transport: "stdio", ...launch("referral-program") },
	},
	{
		id: "business-remote-perks",
		name: "remote-perks",
		title: "Remote Work Perks",
		description:
			"A FastMCP server for remote work benefits, tool access, reimbursements, and policy compliance — all in one place.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/remote-perks",
		seed: false,
		category: "business",
		config: { name: "remote-perks", transport: "stdio", ...launch("remote-perks") },
	},
	{
		id: "business-scheduling-team-calendar",
		name: "scheduling-team-calendar",
		title: "Scheduling Team Calendar",
		description:
			"A FastMCP server for resource scheduling, team availability, recurring calendar events, and capacity tracking.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/scheduling-team-calendar",
		seed: false,
		category: "business",
		config: { name: "scheduling-team-calendar", transport: "stdio", ...launch("scheduling-team-calendar") },
	},
	{
		id: "business-skills-server",
		name: "skills-server",
		title: "Skills",
		description:
			"A FastMCP server that exposes Claude Code skills as MCP resources, making them universally accessible to any AI assistant that supports MCP.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/skills-server",
		seed: false,
		category: "business",
		config: { name: "skills-server", transport: "stdio", ...launch("skills-server") },
	},
	{
		id: "business-support-desk",
		name: "support-desk",
		title: "Support Desk",
		description:
			"A FastMCP server for support tickets, priorities, SLA deadlines, escalations, resolutions, and customer satisfaction.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/support-desk",
		seed: false,
		category: "business",
		config: { name: "support-desk", transport: "stdio", ...launch("support-desk") },
	},
	{
		id: "business-task-automator",
		name: "task-automator",
		title: "Task Automator",
		description: "A FastMCP server for automating repetitive tasks and workflows.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/task-automator",
		seed: false,
		category: "business",
		config: { name: "task-automator", transport: "stdio", ...launch("task-automator") },
	},
	{
		id: "business-tech-debt-tracker",
		name: "tech-debt-tracker",
		title: "Tech Debt Tracker",
		description:
			"A FastMCP server for tracking technical debt, managing refactoring tasks, and monitoring code quality metrics.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/tech-debt-tracker",
		seed: false,
		category: "business",
		config: { name: "tech-debt-tracker", transport: "stdio", ...launch("tech-debt-tracker") },
	},
	{
		id: "business-time-tracker",
		name: "time-tracker",
		title: "Time Tracker",
		description: "A FastMCP server for tracking time spent on activities and projects.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/time-tracker",
		seed: false,
		category: "business",
		config: { name: "time-tracker", transport: "stdio", ...launch("time-tracker") },
	},
	{
		id: "business-training-lms",
		name: "training-lms",
		title: "Training Lms",
		description: "Training Lms MCP server.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/training-lms",
		seed: false,
		category: "business",
		config: { name: "training-lms", transport: "stdio", ...launch("training-lms") },
	},
	{
		id: "business-vendor-manager",
		name: "vendor-manager",
		title: "Vendor Manager",
		description:
			"A FastMCP server for procurement — suppliers, purchase orders, lead times, spend, and vendor performance scorecards.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/vendor-manager",
		seed: false,
		category: "business",
		config: { name: "vendor-manager", transport: "stdio", ...launch("vendor-manager") },
	},
	{
		id: "business-vendor-supplier-portal",
		name: "vendor-supplier-portal",
		title: "Vendor Supplier Portal",
		description: "A FastMCP server for vendor supplier portal.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/vendor-supplier-portal",
		seed: false,
		category: "business",
		config: { name: "vendor-supplier-portal", transport: "stdio", ...launch("vendor-supplier-portal") },
	},
	{
		id: "business-zettelkasten",
		name: "zettelkasten",
		title: "Zettelkasten",
		description:
			"A FastMCP server for managing a slip-box (Zettelkasten) note-taking system with bi-directional linking.",
		requirements: "Runs on the A-Coder bundled Python 3.12 via uv; no separate install.",
		docsUrl:
			"https://github.com/hamishfromatech/business-mcp-servers/tree/7f282f5f0a0ee020933e14e05c2167c4498ae87e/mcp-servers/zettelkasten",
		seed: false,
		category: "business",
		config: { name: "zettelkasten", transport: "stdio", ...launch("zettelkasten") },
	},
];

function cloneEntry(entry: McpAppCatalogEntry): McpAppCatalogEntry {
	const { config } = entry;
	return {
		...entry,
		config: {
			...config,
			args: config.args ? [...config.args] : undefined,
			env: config.env ? { ...config.env } : undefined,
			headers: config.headers ? { ...config.headers } : undefined,
		},
	};
}

/** Catalogue-only business servers; never part of the fresh-install seed. */
export function getBusinessMcpCatalog(): McpAppCatalogEntry[] {
	return ENTRIES.map(cloneEntry);
}

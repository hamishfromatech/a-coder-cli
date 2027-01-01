import { cn } from "../../lib/cn";

export function Card({
	children,
	className,
}: {
	children: React.ReactNode;
	className?: string;
}) {
	return (
		<div
			className={cn(
				"overflow-hidden rounded-lg bg-pi-surface-raised shadow-ring transition-smooth",
				className,
			)}
		>
			{children}
		</div>
	);
}

export function CardHeader({
	children,
	className,
}: {
	children: React.ReactNode;
	className?: string;
}) {
	return (
		<div
			className={cn(
				"border-b border-pi-border px-4 py-3",
				className,
			)}
		>
			{children}
		</div>
	);
}

export function CardBody({
	children,
	className,
}: {
	children: React.ReactNode;
	className?: string;
}) {
	return (
		<div
			className={cn(
				"p-4",
				className,
			)}
		>
			{children}
		</div>
	);
}

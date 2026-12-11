/** One profile's account and how to show it. */
export interface ProfileEntry {
	org: string;
	label: string;
	color?: string;
}

/** The parsed `config.toml` from the profile config. */
export interface ProfileConfig {
	default: string;
	profiles: Record<string, ProfileEntry>;
	/** Directory, relative to home, mapped to a profile name. */
	bindings: Record<string, string>;
}

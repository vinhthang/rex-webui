package version

import "testing"

func TestShortCommit(t *testing.T) {
	original := GitCommit
	t.Cleanup(func() { GitCommit = original })

	for _, tt := range []struct {
		input string
		want  string
	}{
		{"", "dev"},
		{"dev", "dev"},
		{"6dce7f3d75b45b136d74", "6dce7f3d75b4"},
		{"6dce7f3d75b4", "6dce7f3d75b4"},
		{"6dce7f3", "6dce7f3"},
		{"sha-6dce7f3", "sha-6dce7f3"},
	} {
		GitCommit = tt.input
		if got := ShortCommit(); got != tt.want {
			t.Errorf("ShortCommit() with GitCommit %q = %q, want %q", tt.input, got, tt.want)
		}
	}
}

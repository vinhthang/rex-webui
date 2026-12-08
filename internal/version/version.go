package version

const (
	AppName        = "rex-webui"
	APIRevision    = 31
	APIMinRevision = 24
)

var (
	AppVersion = "0.6.0"
	GitCommit  = "dev"
	BuildTime  = ""
)

func ShortCommit() string {
	if GitCommit == "" {
		return "dev"
	}
	return GitCommit[:min(len(GitCommit), 12)]
}

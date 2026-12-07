cask "usage-harbor" do
  version "0.0.0"
  on_arm do
    sha256 "0000000000000000000000000000000000000000000000000000000000000000"
    url "https://github.com/Arittra-Bag/UsageHarbor/releases/download/v#{version}/UsageHarbor-#{version}-macOS-arm64.dmg"
  end
  on_intel do
    sha256 "0000000000000000000000000000000000000000000000000000000000000000"
    url "https://github.com/Arittra-Bag/UsageHarbor/releases/download/v#{version}/UsageHarbor-#{version}-macOS-x64.dmg"
  end
  name "Usage Harbor"
  desc "Local usage reports and limits"
  homepage "https://github.com/Arittra-Bag/UsageHarbor"
  app "Usage Harbor.app"
end

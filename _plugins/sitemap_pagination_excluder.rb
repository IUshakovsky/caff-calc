# frozen_string_literal: true

# Keeps paginated blog index pages (/blog/page/N/) out of the sitemap.
# They render with <meta name="robots" content="noindex,follow">, so
# advertising them in the sitemap sends contradictory signals to crawlers.
# Runs at :lowest so jekyll-paginate-v2 has already created the pages.
module SitemapPaginationExcluder
  class Generator < Jekyll::Generator
    priority :lowest

    def generate(site)
      site.pages.each do |page|
        next unless page.url =~ %r{/blog/page/\d+}
        page.data["sitemap"] = false
      end
    end
  end
end

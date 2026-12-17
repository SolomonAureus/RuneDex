// Real libwayland-client bridge with a wire-level test peer on socketpair.
// No desktop connection, network, GTK window or buffer capture.
#include <assert.h>
#include <poll.h>
#include <pthread.h>
#include <stdatomic.h>
#include <sys/socket.h>
#include <unistd.h>
#include "../native/linux/blur.c"
#include "../native/linux/decoration.c"

struct region_state { struct glass_rect rects[4096]; size_t count; };
enum kind { EMPTY, REGISTRY, COMPOSITOR, SURFACE, REGION, MANAGER, EFFECT, DEC_MANAGER, DECORATION };
struct object { enum kind kind; struct region_state *region; };
struct peer {
    int fd;
    atomic_int stop, commits, current_count;
    int advertise_decoration;
    atomic_int decoration_requests, decoration_releases;
    struct region_state pending, current;
    struct object objects[4096];
};
static void event(struct peer *p, uint32_t id, uint16_t op, const void *data, size_t n) {
    assert(n % 4 == 0);
    uint32_t header[2] = {id, ((uint32_t)n + 8) << 16 | op};
    assert(write(p->fd, header, 8) == 8);
    if (n) assert(write(p->fd, data, n) == (ssize_t)n);
}
static void advertise(struct peer *p, uint32_t id, uint32_t name, const char *interface) {
    uint32_t data[64] = {name, (uint32_t)strlen(interface) + 1};
    size_t padded = (strlen(interface) + 4) & ~(size_t)3;
    memcpy(data + 2, interface, strlen(interface) + 1);
    data[2 + padded / 4] = 1;
    event(p, id, 0, data, 12 + padded);
}
static void request(struct peer *p, uint32_t id, uint16_t op, const uint32_t *a) {
    assert(id < 4096);
    if (id == 1) {
        if (op == 0) { // wl_display.sync
            uint32_t serial = 1;
            event(p, a[0], 0, &serial, 4);
            event(p, 1, 1, a, 4); // wl_display.delete_id
        } else { // wl_display.get_registry
            assert(op == 1 && a[0] < 4096);
            p->objects[a[0]].kind = REGISTRY;
            advertise(p, a[0], 1, "wl_compositor");
            advertise(p, a[0], 2, "ext_background_effect_manager_v1");
            if (p->advertise_decoration) advertise(p, a[0], 3, "org_kde_kwin_server_decoration_manager");
        }
        return;
    }
    struct object *o = &p->objects[id];
    if (o->kind == REGISTRY) {
        assert(op == 0);
        uint32_t created = a[3 + (a[1] + 3) / 4]; // bind: name, string, version, new_id
        assert(created < 4096);
        p->objects[created].kind = a[0] == 1 ? COMPOSITOR : a[0] == 2 ? MANAGER : DEC_MANAGER;
        if (a[0] == 2) { uint32_t flags = 1; event(p, created, 0, &flags, 4); }
        if (a[0] == 3) { uint32_t mode = 2; event(p, created, 0, &mode, 4); }
    } else if (o->kind == DEC_MANAGER) {
        assert(op == 0 && a[0] < 4096 && a[1] < 4096 && p->objects[a[1]].kind == SURFACE);
        p->objects[a[0]].kind = DECORATION;
        uint32_t mode = 2; event(p, a[0], 0, &mode, 4);
    } else if (o->kind == DECORATION && op == 1) {
        assert(a[0] == 1); // Client owns controls; never request a second titlebar.
        assert(atomic_load(&p->commits) == 0); // Before first GTK surface commit.
        atomic_fetch_add(&p->decoration_requests, 1);
        event(p, id, 0, a, 4);
    } else if (o->kind == COMPOSITOR) {
        assert(a[0] < 4096 && op < 2);
        struct object *created = &p->objects[a[0]];
        created->kind = op == 0 ? SURFACE : REGION;
        if (created->kind == REGION) { created->region = calloc(1, sizeof(struct region_state)); assert(created->region); }
    } else if (o->kind == MANAGER && op == 1) {
        assert(a[0] < 4096 && a[1] < 4096 && p->objects[a[1]].kind == SURFACE);
        p->objects[a[0]].kind = EFFECT;
    } else if (o->kind == REGION && op == 1) {
        assert(o->region->count < 4096);
        o->region->rects[o->region->count++] = (struct glass_rect){(int)a[0], (int)a[1], (int)a[2], (int)a[3], 0};
    } else if (o->kind == EFFECT && op == 1) {
        assert(a[0] < 4096);
        p->pending = a[0] ? *p->objects[a[0]].region : (struct region_state){0};
    } else if (o->kind == SURFACE && op == 6) {
        p->current = p->pending;
        atomic_store(&p->current_count, (int)p->current.count);
        atomic_fetch_add(&p->commits, 1);
    } else {
        assert(op == 0);
        if (o->kind == DECORATION) atomic_fetch_add(&p->decoration_releases, 1);
        free(o->region); *o = (struct object){0};
        event(p, 1, 1, &id, 4);
    }
}
static void *run_peer(void *data) {
    struct peer *p = data;
    uint32_t buffer[16384]; size_t used = 0;
    while (!atomic_load(&p->stop)) {
        struct pollfd fd = {.fd = p->fd, .events = POLLIN};
        if (poll(&fd, 1, 10) <= 0) continue;
        ssize_t n = read(p->fd, (char *)buffer + used, sizeof(buffer) - used);
        if (n <= 0) break;
        used += (size_t)n;
        while (used >= 8) {
            size_t size = buffer[1] >> 16;
            assert(size >= 8 && size <= sizeof(buffer) && size % 4 == 0);
            if (used < size) break;
            request(p, buffer[0], (uint16_t)buffer[1], buffer + 2);
            used -= size; memmove(buffer, (char *)buffer + size, used);
        }
    }
    return NULL;
}
static void find_compositor(void *data, struct wl_registry *registry, uint32_t name, const char *interface, uint32_t version) {
    (void)version;
    if (!strcmp(interface, "wl_compositor")) *(struct wl_compositor **)data = wl_registry_bind(registry, name, &wl_compositor_interface, 1);
}
static const struct wl_registry_listener listener = {.global = find_compositor, .global_remove = global_remove};
static int covers(const struct region_state *region, int x, int y) {
    for (size_t i = 0; i < region->count; i++) {
        struct glass_rect r = region->rects[i];
        if (x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height) return 1;
    }
    return 0;
}
static void test_decoration(int available) {
    int sockets[2]; assert(socketpair(AF_UNIX, SOCK_STREAM, 0, sockets) == 0);
    struct peer p = {.fd = sockets[0], .advertise_decoration = available}; pthread_t thread;
    assert(pthread_create(&thread, NULL, run_peer, &p) == 0);
    struct wl_display *display = wl_display_connect_to_fd(sockets[1]); assert(display);
    struct wl_registry *registry = wl_display_get_registry(display);
    struct wl_compositor *compositor = NULL;
    wl_registry_add_listener(registry, &listener, &compositor);
    assert(wl_display_roundtrip(display) >= 0 && compositor);
    struct wl_surface *surface = wl_compositor_create_surface(compositor);
    char error[512] = {0};
    struct glass_decoration *decoration = glass_decoration_create(display, surface, error, sizeof(error));
    if (available) {
        assert(decoration && glass_decoration_poll(decoration) == 1);
        assert(atomic_load(&p.decoration_requests) == 1);
        // Negotiation must not draw/commit, or alter blur state.
        assert(atomic_load(&p.commits) == 0);
        glass_decoration_destroy(decoration);
        assert(wl_display_roundtrip(display) >= 0);
        assert(atomic_load(&p.decoration_releases) == 1);
    } else {
        assert(!decoration && strstr(error, "no KDE window decoration protocol"));
        assert(atomic_load(&p.decoration_requests) == 0);
    }
    wl_surface_destroy(surface); wl_compositor_destroy(compositor); wl_registry_destroy(registry);
    assert(wl_display_roundtrip(display) >= 0);
    wl_display_disconnect(display); atomic_store(&p.stop, 1); pthread_join(thread, NULL); close(p.fd);
}
int main(void) {
    alarm(10);
    test_decoration(1);
    test_decoration(0);
    int sockets[2]; assert(socketpair(AF_UNIX, SOCK_STREAM, 0, sockets) == 0);
    struct peer p = {.fd = sockets[0]}; pthread_t thread;
    assert(pthread_create(&thread, NULL, run_peer, &p) == 0);
    struct wl_display *display = wl_display_connect_to_fd(sockets[1]); assert(display);
    struct wl_registry *registry = wl_display_get_registry(display);
    struct wl_compositor *compositor = NULL;
    wl_registry_add_listener(registry, &listener, &compositor);
    assert(wl_display_roundtrip(display) >= 0 && compositor);
    struct wl_surface *surface = wl_compositor_create_surface(compositor);
    char error[512] = {0};
    struct glass_blur *blur = glass_blur_create(display, surface, error, sizeof(error));
    if (!blur) fprintf(stderr, "%s\n", error);
    assert(blur);
    struct glass_rect full = {0, 0, 1440, 900, 0};
    assert(glass_blur_update(blur, &full, 1));
    assert(wl_display_roundtrip(display) >= 0);
    assert(atomic_load(&p.commits) == 0 && atomic_load(&p.current_count) == 0);
    assert(glass_blur_commit(blur)); assert(wl_display_roundtrip(display) >= 0);
    assert(atomic_load(&p.commits) == 1);
    assert(covers(&p.current, 1439, 899) && covers(&p.current, 1050, 750));
    assert(glass_blur_commit(blur)); assert(wl_display_roundtrip(display) >= 0);
    assert(atomic_load(&p.commits) == 1);
    full.width = 800; full.height = 540;
    assert(glass_blur_update(blur, &full, 1) && glass_blur_commit(blur));
    assert(wl_display_roundtrip(display) >= 0);
    assert(covers(&p.current, 799, 539) && !covers(&p.current, 800, 540));
    assert(glass_blur_update(blur, NULL, 0) && glass_blur_commit(blur));
    assert(wl_display_roundtrip(display) >= 0 && atomic_load(&p.current_count) == 0);
    glass_blur_destroy(blur); wl_surface_destroy(surface); wl_compositor_destroy(compositor); wl_registry_destroy(registry);
    assert(wl_display_roundtrip(display) >= 0);
    wl_display_disconnect(display); atomic_store(&p.stop, 1); pthread_join(thread, NULL); close(p.fd);
    puts("PASS: client decoration request before mapping, unsupported fallback, full-window blur, deferred commit, resize, clear and cleanup.");
}
